// Runs the due rows (D-221). An instance holds a row through its lease, set
// by an update that only one instance counts and renewed while its run runs;
// each claim counts an attempt, and a run that fails waits twice as long each
// time, up to ten attempts. A run of a keyed job holds its key while it runs:
// the unique column lets one run of each key run (D-365).
import type { RecordOf } from 'ultimabase'
import { PublicError } from 'ultimabase'
import { appLogger, logFailure } from 'ultimabase/internal'
import type { JobRecord } from './define-job.ts'
import { nextOn } from './define-job.ts'
import { hold, lease } from './lease.ts'
import { JobsRun, M } from './model.ts'
import type { Claimed } from './claims.ts'
import { claimAll, due } from './claims.ts'
import type { Due, Running } from './state.ts'

/** The attempts of a run before it turns `failed`. */
export const attempts = 10
/** Ten seconds, the wait after a first failure. */
export const backoff: number = 10 * 1000
/** The runs an instance runs at once, started at a commit or found (D-302). */
const atOnce = 20

type Row = RecordOf<typeof JobsRun>

/**
 * The row, once this instance holds it until `held`, and its key if it has
 * one: one update returns it. A row whose key another run holds waits.
 */
async function claim(app: Running, { id, key }: Due, now: number, held: Date) {
	const where = { AND: [{ id }, due(app, new Date(now))] }
	try {
		// Counted as it starts: a run that stops its instance counts too.
		const data = { lockedUntil: held, holding: key, attempts: { increment: 1 } }
		const [row] = await JobsRun.updateManyAndReturn({ where, data }, M)
		return row
	} catch (error) {
		const taken =
			error instanceof PublicError && error.code === 'UNIQUE_VIOLATION'
		if (key === null || !taken) throw error
	}
	await JobsRun.updateMany({ where, data: { lockedUntil: held } }, M)
	// The run holding the key may have ended before the row waited.
	const holders = await JobsRun.count({ where: { holding: key } }, M)
	if (holders === 0) await release(app, key)
	return undefined
}

/** Lets the rows waiting for the key run, and starts the first due. */
async function release(app: Running, key: string): Promise<void> {
	const rows = await JobsRun.updateManyAndReturn(
		{
			where: { key, state: 'pending', holding: null },
			data: { lockedUntil: null },
		},
		M,
	)
	const [first] = rows.toSorted((a, b) => a.dueAt.getTime() - b.dueAt.getTime())
	if (first !== undefined && first.dueAt.getTime() <= Date.now()) {
		void start(app, first)
	}
}

/** A recurring row's first due time after `now`, on its cadence. */
function following(row: Row, cadence: string, now: number): Date {
	const next = nextOn(cadence, row.dueAt.getTime())
	// Missed occurrences run once: the next is the first after now.
	return new Date(next <= now ? nextOn(cadence, now) : next)
}

/** An error's message as the database stores it: no NUL, no lone surrogate. */
function messageOf(error: unknown): string {
	try {
		const message = error instanceof Error ? error.message : String(error)
		return message.replaceAll('\0', '').toWellFormed()
	} catch {
		return 'An unprintable value.'
	}
}

/** What a failed run writes to its row. */
function failed(app: Running, row: Row, error: unknown, now: number) {
	const message = messageOf(error)
	const facts = { job: row.job, run: row.id }
	if (row.schedule !== null) {
		logFailure(app.logger, error, `The job ${row.job} failed.`, facts)
		const dueAt = following(row, row.schedule, now)
		return { dueAt, attempts: 0, lockedUntil: null, error: message }
	}
	const freed = { lockedUntil: null, holding: null, error: message }
	const tried = row.attempts
	const last = tried >= attempts
	if (last) {
		logFailure(
			app.logger,
			error,
			`The job ${row.job} failed: its run is kept.`,
			facts,
		)
	} else {
		app.logger.warn(
			{ ...facts, err: error },
			`The job ${row.job} failed: it runs again.`,
		)
	}
	return {
		attempts: tried,
		...freed,
		...(last
			? { state: 'failed' }
			: { dueAt: new Date(Date.now() + backoff * 2 ** (tried - 1)) }),
	}
}

/** What a run writes to its row: its failure, its next time, or none. */
async function ran(app: Running, row: Row, job: JobRecord, now: number) {
	const { id, input } = row
	const logger = appLogger().child({ job: row.job, run: id })
	try {
		await job.run(
			job.input === undefined ? { id, logger } : { id, input, logger },
		)
	} catch (error) {
		return failed(app, row, error, now)
	}
	if (row.schedule === null) return undefined
	const dueAt = following(row, row.schedule, now)
	return { dueAt, attempts: 0, lockedUntil: null, error: null }
}

/** What ends a row whose runs never ended: they stopped their instance. */
function stopped(app: Running, row: Row) {
	const facts = { job: row.job, run: row.id }
	const message = `The job ${row.job} never ended its last ${attempts} runs: its run is kept.`
	app.logger.error(facts, message)
	const error = `Its last ${attempts} runs never ended.`
	return { state: 'failed', lockedUntil: null, holding: null, error }
}

/** Runs the row once this instance holds it, or the row a pass claimed; whether it did. */
async function runRow(
	app: Running,
	target: Due,
	claimed?: Claimed,
): Promise<boolean> {
	const { id, key } = target
	const now = claimed?.now ?? Date.now()
	let held = claimed?.held ?? new Date(now + lease)
	const row = claimed ? claimed.row : await claim(app, target, now, held)
	// A claimed row's job is one this instance declares.
	const job = app.jobs.get(row?.job ?? '')
	if (row === undefined || job === undefined) return false
	let data: Awaited<ReturnType<typeof ran>> | ReturnType<typeof stopped>
	if (row.attempts > attempts) {
		data = stopped(app, row)
	} else {
		const end = hold(app, row, held)
		try {
			data = await ran(app, row, job, now)
		} finally {
			held = await end()
		}
	}
	// Only while this instance holds the row: another took it over after.
	const where = { id, lockedUntil: held }
	let { count } =
		data === undefined
			? await JobsRun.deleteMany({ where }, M)
			: await JobsRun.updateMany(
					{ where: { ...where, schedule: row.schedule }, data },
					M,
				)
	if (count === 0 && row.schedule !== null) {
		// A newer version set its schedule meanwhile: its due time stays (D-485).
		const freed = { attempts: 0, lockedUntil: null }
		;({ count } = await JobsRun.updateMany({ where, data: freed }, M))
	}
	if (count === 0) {
		const facts = { job: row.job, run: id }
		const message = `The job ${row.job} outlived its lease: another instance took it over.`
		app.logger.warn(facts, message)
	} else if (key !== null) {
		await release(app, key)
	}
	return true
}

/** The runs this instance has started and not finished, and their rows. */
const running = new Map<Promise<unknown>, string>()

// The runs that hold one of the `atOnce` places (D-302), those waiting for
// one in the order they started, and the passes waiting for room.
let active = 0
let closed = false
const waiting: ((admitted: boolean) => void)[] = []
const roomy: (() => void)[] = []

/** A place for a run, or false once the instance stops. */
function admit(): Promise<boolean> {
	if (closed) return Promise.resolve(false)
	if (active < atOnce && waiting.length === 0) {
		active += 1
		return Promise.resolve(true)
	}
	return new Promise((resolve) => waiting.push(resolve))
}

/** Gives a run's place to the oldest waiting one, or makes room. */
function free(): void {
	const next = waiting.shift()
	if (next !== undefined) {
		next(true)
		return
	}
	active -= 1
	for (const resolve of roomy.splice(0)) resolve()
}

/** Once no run waits for a place and one is free, or the instance stops. */
function room(): Promise<void> {
	if (closed || (active < atOnce && waiting.length === 0)) {
		return Promise.resolve()
	}
	return new Promise((resolve) => roomy.push(resolve))
}

/** Lets runs start again, when the plugin starts. */
export function open(): void {
	closed = false
}

/** Drops the runs waiting for a place: their rows stay due for any instance. */
export function close(): void {
	closed = true
	for (const resolve of waiting.splice(0)) resolve(false)
	for (const resolve of roomy.splice(0)) resolve()
}

/** A failure outside a job: it ends the poll and fails `runJobs()`. */
function broke(app: Running, error: unknown, id: string): false {
	failure ??= { error }
	logFailure(app.logger, error, 'A job could not run.', { run: id })
	return false
}

/** Tracks the run of a row, from its start to its end, a failure outside its job logged. */
function tracked(app: Running, id: string, run: Promise<boolean>) {
	const ended = run.catch((error: unknown) => broke(app, error, id))
	running.set(ended, id)
	void ended.finally(() => running.delete(ended))
	return ended
}

/** Starts the row's run once it has a place. */
export function start(app: Running, target: Due): Promise<boolean> {
	const run = admit().then(
		async (admitted) => admitted && runRow(app, target).finally(free),
	)
	return tracked(app, target.id, run)
}

/** The first failure of a run outside its job, as when the database is down. */
let failure: { readonly error: unknown } | undefined

/**
 * Starts the rows due now once the runs before them all have a place, so
 * that a slow run holds only its own; whether it found any. It takes the
 * free places, reads as many due rows and claims the unkeyed ones at once
 * (D-427); a keyed row claims its key as its run starts.
 */
async function pass(app: Running): Promise<boolean> {
	await room()
	if (closed || failure !== undefined) return false
	const places = atOnce - active
	// Kicks took the places while it waited: it waits for another.
	if (places === 0) return true
	active += places
	let started = 0
	try {
		const rows = await JobsRun.findMany(
			{
				// Not a row whose run waits here for its key's transaction (D-427).
				where: {
					AND: [due(app, new Date()), { id: { notIn: [...running.values()] } }],
				},
				orderBy: [{ dueAt: 'asc' }],
				take: places,
				select: { id: true, key: true },
			},
			M,
		)
		// The instance stopped while it read: its rows stay due (D-302).
		if (closed) return false
		const claimed = await claimAll(app, rows, Date.now()).catch(
			(error: unknown) => broke(app, error, rows[0]?.id ?? ''),
		)
		if (claimed === false) return false
		for (const row of rows) {
			const run = runRow(app, row, claimed.get(row.id)).finally(free)
			void tracked(app, row.id, run)
			started += 1
		}
		return rows.length > 0
	} finally {
		// The places no run took.
		for (let unused = started; unused < places; unused++) free()
	}
}

/** Starts the due rows until none is, or until a run fails outside its job. */
export async function passes(app: Running): Promise<void> {
	failure = undefined
	while (await pass(app));
}

/** Waits for the runs this instance started. */
export async function settled(): Promise<void> {
	await Promise.all(running.keys())
}

/** Waits for the runs this instance started, `wait` ms at most; the rows left. */
export async function settledWithin(wait: number): Promise<readonly string[]> {
	let timer: NodeJS.Timeout | undefined
	const late = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, wait)
	})
	await Promise.race([settled(), late])
	clearTimeout(timer)
	return [...running.values()]
}

/**
 * Runs the due rows, and those their runs enqueue, until none is due:
 * what `runJobs()` does.
 */
export async function drain(app: Running): Promise<void> {
	failure = undefined
	const where = due(app, new Date())
	// The passes of the rows due now, and 100 for those their runs enqueue.
	const most = 100 + Math.floor((await JobsRun.count({ where }, M)) / atOnce)
	for (let rounds = 0; rounds < most; rounds++) {
		await settled()
		const found = await pass(app)
		if (failure !== undefined) {
			const { error } = failure
			throw new Error('runJobs could not run a job.', { cause: error })
		}
		if (!found && running.size === 0) return
	}
	throw new Error(
		`runJobs stopped after ${most} passes: a job enqueues a run due at once each time it runs.`,
	)
}

/** Creates, re-times, sets pending again and deletes the recurring rows. */
export async function schedule(app: Running): Promise<void> {
	const now = Date.now()
	const rows = await JobsRun.findMany(
		{ where: { recurring: { not: null } } },
		M,
	)
	for (const row of rows) {
		const job = app.jobs.get(row.recurring ?? '')
		if (job?.schedule === undefined) {
			// Another instance starting at once may have deleted it.
			await JobsRun.deleteMany({ where: { id: row.id } }, M)
		} else if (job.schedule !== row.schedule || row.state !== 'pending') {
			const { schedule: given } = job
			const dueAt = new Date(nextOn(job.schedule, now))
			const data = { schedule: given, state: 'pending', attempts: 0, dueAt }
			await JobsRun.update({ where: { id: row.id }, data }, M)
		}
	}
	const known = new Set(rows.map((row) => row.recurring))
	for (const job of app.jobs.values()) {
		if (job.schedule === undefined || known.has(job.name)) continue
		const create = {
			job: job.name,
			recurring: job.name,
			schedule: job.schedule,
			state: 'pending',
			dueAt: new Date(nextOn(job.schedule, now)),
			attempts: 0,
		}
		await JobsRun.create({ data: create }, M).catch((error: unknown) => {
			// Another instance starting at once may have created it.
			const taken =
				error instanceof PublicError && error.code === 'UNIQUE_VIOLATION'
			if (!taken) throw error
		})
	}
}
