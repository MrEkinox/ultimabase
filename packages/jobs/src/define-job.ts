// `defineJob` (D-221): a job takes an input, or runs `every` milliseconds,
// or on a `cron` pattern. A job with no schedule is enqueued, from its
// definition, in the current transaction (D-36), and its `key` runs one run
// of each key at a time (D-365).
import { Cron } from 'croner'
import type { Logger } from 'ultimabase'
import { Refused } from 'ultimabase'
import { checked, standardOf } from 'ultimabase/internal'
import { JobsRun, M } from './model.ts'
import { runningOf } from './state.ts'

/**
 * Standard Schema (standardschema.dev), the part a job reads. Its
 * specification asks for the interface to be copied, not imported.
 */
export interface StandardSchema<I = unknown, O = I> {
	readonly '~standard': {
		readonly version: 1
		readonly vendor: string
		readonly validate: (value: unknown) => unknown
		readonly types?: { readonly input: I; readonly output: O } | undefined
	}
}

type Types<S> =
	S extends StandardSchema<infer I, infer O>
		? { readonly input: I; readonly output: O }
		: never

/** What a job's `run` returns, which nothing reads. */
type Done = unknown

type Facts = {
	/** The id of the run's row, the key that makes its effect idempotent. */
	readonly id: string
	/** The application's logger, bound to the job and the run (D-364). */
	readonly logger: Logger
}

type Schedule = {
	readonly input?: never
	readonly every?: never
	readonly cron?: never
	readonly timeZone?: never
	readonly key?: never
}

type InputDefinition<N, S> = Omit<Schedule, 'input' | 'key'> & {
	readonly name: N
	/** Validated when the run is enqueued, and stored as JSON. */
	readonly input: S
	/**
	 * The run's key, from its validated input: a run of a key waiting adds
	 * none, and one run of each key runs at a time (D-365).
	 */
	readonly key?: (input: Types<S>['output']) => string
	readonly run: (facts: Facts & { readonly input: Types<S>['output'] }) => Done
}

type PlainDefinition<N> = Omit<Schedule, 'key'> & {
	readonly name: N
	/** The runs' key: a run waiting adds none, one runs at a time (D-365). */
	readonly key?: () => string
	readonly run: (facts: Facts) => Done
}

type EveryDefinition<N> = Omit<Schedule, 'every'> & {
	readonly name: N
	/** In milliseconds. */
	readonly every: number
	readonly run: (facts: Facts) => Done
}

type CronDefinition<N> = Omit<Schedule, 'cron' | 'timeZone'> & {
	readonly name: N
	/** Five fields: minute, hour, day of the month, month, day of the week. */
	readonly cron: string
	/** An IANA time zone, such as `'Europe/Paris'`: `'UTC'` by default. */
	readonly timeZone?: string
	readonly run: (facts: Facts) => Done
}

/** `enqueue`'s options. */
export interface EnqueueOptions {
	/** In milliseconds, how long the run waits. */
	readonly after?: number
}

/** A job enqueued from server code. */
export interface Job<N extends string, I> {
	readonly name: N
	/**
	 * Writes a run in the current transaction, or alone outside one: it
	 * exists if and only if the transaction commits.
	 */
	readonly enqueue: (
		...args: [I] extends [never]
			? [options?: EnqueueOptions]
			: [input: I, options?: EnqueueOptions]
	) => Promise<void>
}

/** A job that runs on its schedule, never enqueued. */
export interface RecurringJob<N extends string> {
	readonly name: N
}

type Standard = NonNullable<ReturnType<typeof standardOf>>

/** What the plugin reads of a job. */
export interface JobRecord {
	readonly name: string
	readonly input: Standard | undefined
	/** `every <ms>` or `cron <pattern> <zone>`, for a recurring job. */
	readonly schedule: string | undefined
	/** A keyed job's key, from the run's validated input. */
	readonly key: ((input: unknown) => unknown) | undefined
	readonly run: (facts: Facts & { readonly input?: unknown }) => Done
}

const records = new WeakMap<object, JobRecord>()

/** A `defineJob` value's record. */
export function recordOf(job: unknown): JobRecord | undefined {
	return typeof job === 'object' && job !== null ? records.get(job) : undefined
}

/** A positive number of milliseconds ending before the year 10000 (D-94). */
const isDuration = (value: unknown): value is number =>
	typeof value === 'number' &&
	value > 0 &&
	value < Date.UTC(10_000, 0, 1) - Date.now()

const notDuration = (name: string, key: string): string =>
	`${name}: ${key} is a positive number of milliseconds, ending before the year 10000.`

const cronOf = (pattern: string, timezone: string): Cron =>
	new Cron(pattern, { timezone, mode: '5-part' })

/** Refuses a pattern or a zone croner does not accept, or one that never runs. */
function checkCron(name: string, pattern: unknown, zone: unknown): void {
	if (typeof pattern !== 'string') {
		throw new Refused(`${name}: cron is a pattern of five fields.`)
	}
	if (zone !== undefined && typeof zone !== 'string') {
		throw new Refused(`${name}: timeZone is an IANA time zone.`)
	}
	let first: Date | null
	try {
		first = cronOf(pattern, zone ?? 'UTC').nextRun()
	} catch (error) {
		throw new Refused(`${name}: ${String(error)}`, { cause: error })
	}
	if (first === null) {
		throw new Refused(`${name}: cron ${JSON.stringify(pattern)} never runs.`)
	}
}

/**
 * The first due time after `from` on a schedule as a row stores it: the row's
 * own, which a newer version may have changed (D-485).
 */
export function nextOn(schedule: string, from: number): number {
	const every = /^every (.+)$/u.exec(schedule)?.[1]
	if (every !== undefined) return from + Number(every)
	const [, pattern = '', zone = ''] =
		/^cron "(.+)" "(.+)"$/u.exec(schedule) ?? []
	const next = cronOf(pattern, zone).nextRun(new Date(from))
	if (next === null) throw new Error(`${schedule} has no next time.`)
	return next.getTime()
}

/** The record of a job's definition, checked at import. */
function recordFor(definition: object): JobRecord {
	const read = (key: string): unknown => Reflect.get(definition, key)
	const [name, input, every, cron, timeZone, run, key] = [
		'name',
		'input',
		'every',
		'cron',
		'timeZone',
		'run',
		'key',
	].map(read)
	if (typeof name !== 'string' || name === '') {
		throw new Refused('defineJob: name is a non-empty string.')
	}
	if (typeof run !== 'function')
		throw new Refused(`${name}: run is a function.`)
	const forms = [input, every, cron].filter((form) => form !== undefined)
	if (forms.length > 1) {
		throw new Refused(`${name}: a job takes one of input, every and cron.`)
	}
	if (timeZone !== undefined && cron === undefined) {
		throw new Refused(`${name}: timeZone goes with cron.`)
	}
	if (key !== undefined && typeof key !== 'function') {
		throw new Refused(`${name}: key is a function.`)
	}
	if (key !== undefined && (every !== undefined || cron !== undefined)) {
		throw new Refused(`${name}: a recurring job takes no key.`)
	}
	const standard = standardOf(input)
	if (input !== undefined && standard === undefined) {
		throw new Refused(`${name}: input is a Standard Schema.`)
	}
	if (every !== undefined && !isDuration(every)) {
		throw new Refused(notDuration(name, 'every'))
	}
	if (cron !== undefined) checkCron(name, cron, timeZone)
	// checkCron refused a pattern or a zone that is no string.
	const schedule =
		cron !== undefined
			? `cron ${JSON.stringify(cron)} ${JSON.stringify(timeZone ?? 'UTC')}`
			: every === undefined
				? undefined
				: `every ${every}`
	const runs = (facts: Facts & { readonly input?: unknown }): Done =>
		Reflect.apply(run, undefined, [facts])
	const keys =
		key === undefined
			? undefined
			: (value: unknown): unknown => Reflect.apply(key, undefined, [value])
	return { name, input: standard, schedule, key: keys, run: runs }
}

/**
 * The input's validated value. An invalid one is the server's own error, not
 * the client's: a plain error, which answers 500 and is logged.
 */
async function validated(name: string, standard: Standard, input: unknown) {
	const result = await checked(standard, input, [], name)
	if ('issues' in result) {
		const issues = result.issues.map(
			({ path, message }) => `${path.join('.') || 'input'}: ${message}`,
		)
		throw new Error(
			`${name}.enqueue received an invalid input: ${issues.join('; ')}`,
		)
	}
	return result.value
}

async function enqueue(record: JobRecord, args: readonly unknown[]) {
	const { name, input: schema } = record
	const [input, options] =
		schema === undefined ? [undefined, args[0]] : [args[0], args[1]]
	const after: unknown =
		typeof options === 'object' && options !== null
			? Reflect.get(options, 'after')
			: undefined
	if (after !== undefined && !isDuration(after)) {
		throw new TypeError(notDuration(name, 'after'))
	}
	if (runningOf(`${name}.enqueue`).jobs.get(name) !== record) {
		throw new Error(`${name} is not in jobsPlugin's jobs.`)
	}
	const value =
		schema === undefined ? null : await validated(name, schema, input)
	const key = keyOf(record, value)
	const dueAt = new Date(Date.now() + (after ?? 0))
	if (key !== null && (await joined(key, dueAt))) return
	// Stored as JSON: a date as its ISO string, an undefined key left out.
	const json: unknown = JSON.parse(JSON.stringify(value ?? null))
	const data = {
		job: name,
		input: json,
		key,
		state: 'pending',
		dueAt,
		attempts: 0,
	}
	await JobsRun.create({ data }, M)
}

/** The run's key, the job's name with it, or null for a job with none. */
function keyOf(record: JobRecord, value: unknown): string | null {
	if (record.key === undefined) return null
	const key = record.key(value)
	if (typeof key !== 'string') {
		throw new TypeError(`${record.name}: key returns a string.`)
	}
	return JSON.stringify([record.name, key])
}

/**
 * Whether a run of the key waits: it keeps its input and runs at the earlier
 * due time (D-365).
 */
async function joined(key: string, dueAt: Date): Promise<boolean> {
	const [waiting] = await JobsRun.findMany(
		{
			where: { key, state: 'pending', holding: null },
			orderBy: [{ dueAt: 'asc' }],
			take: 1,
			select: { id: true, dueAt: true },
		},
		M,
	)
	if (waiting === undefined) return false
	// Written even unchanged: the row stays locked until the caller commits, so
	// no instance runs it before, on state the caller has not written yet.
	const data = { dueAt: dueAt < waiting.dueAt ? dueAt : waiting.dueAt }
	const where = { id: waiting.id, holding: null }
	const { count } = await JobsRun.updateMany({ where, data }, M)
	// Claimed meanwhile, it runs without this enqueue: a new run waits.
	return count > 0
}

export function defineJob<
	const N extends string,
	const S extends StandardSchema,
>(definition: InputDefinition<N, S>): Job<N, Types<S>['input']>
export function defineJob<const N extends string>(
	definition: PlainDefinition<N>,
): Job<N, never>
export function defineJob<const N extends string>(
	definition: EveryDefinition<N> | CronDefinition<N>,
): RecurringJob<N>
export function defineJob(definition: {
	readonly name: string
}): Job<string, unknown> | RecurringJob<string> {
	const record = recordFor(definition)
	const job = Object.freeze(
		record.schedule === undefined
			? {
					name: record.name,
					enqueue: async (...args: unknown[]) => enqueue(record, args),
				}
			: { name: record.name },
	)
	records.set(job, record)
	return job
}
