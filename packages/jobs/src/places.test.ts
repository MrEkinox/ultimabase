// Places (D-302) on `memory()`: an instance runs at most 20 runs at once,
// kicked at their commit or found by the poll; a slow run holds only its own
// place; the runs waiting for one are dropped when the instance stops; a
// failure outside a job ends the poll and fails runJobs().
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runJobs, testApplication } from '@ultimabase/testing'
import type { Adapter, Logger } from 'ultimabase'
import { defineApp, memory } from 'ultimabase'
import { quietRuns } from 'ultimabase/internal'
import { defineJob, jobsPlugin } from './index.ts'
import { JobsRun, M } from './model.ts'
import { lease } from './lease.ts'
import { close, drain, passes, settled, start } from './runner.ts'
import { runningOf } from './state.ts'
import { kept } from './test/kept.ts'

const lines: { level: string; message: string }[] = []
const logger: Logger = {
	info: () => undefined,
	warn: (_facts: object | string, message?: string) => {
		lines.push({ level: 'warn', message: String(message) })
	},
	error: (_facts: object | string, message?: string) => {
		lines.push({ level: 'error', message: String(message) })
	},
	child: () => logger,
}

// The held runs wait for the gate; `release` opens it.
let release: () => void = () => undefined
let gate: Promise<void> = Promise.resolve()
function shut(): void {
	gate = new Promise((resolve) => {
		release = resolve
	})
}
let inFlight = 0
let peak = 0
let held = 0
let late = false
const holding = defineJob({
	name: 'holding',
	run: async () => {
		inFlight += 1
		peak = Math.max(peak, inFlight)
		try {
			await gate
		} finally {
			inFlight -= 1
			held += 1
		}
		if (late) throw new Error('Late.')
	},
})
let quick = 0
const quickly = defineJob({
	name: 'quickly',
	run: () => {
		quick += 1
	},
})

const once = defineJob({
	name: 'once',
	key: () => 'one',
	run: () => {
		quick += 1
	},
})

const hour = 60 * 60 * 1000

// `memory()`, whose writes fail while `down` is set, as a database that is
// down, which counts its writes, and runs `meanwhile` once after a read of
// the due rows, as another instance would.
let down = false
let writes = 0
let meanwhile: (() => Promise<void>) | undefined
function failing(): Adapter {
	const base = memory()
	return {
		...base,
		find: async (read) => {
			const found = await base.find(read)
			const then = meanwhile
			if (then !== undefined && read.model === 'JobsRun') {
				meanwhile = undefined
				await then()
			}
			return found
		},
		write: async (write) => {
			writes += 1
			if (down) throw new Error('Down.')
			return base.write(write)
		},
	}
}
const jobs = [holding, quickly]

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] })
	lines.length = 0
	inFlight = 0
	peak = 0
	held = 0
	quick = 0
	down = false
	late = false
	meanwhile = undefined
})
afterEach(() => {
	release()
	vi.useRealTimers()
})

describe('an instance', () => {
	testApplication(
		defineApp({
			database: memory(),
			models: [],
			plugins: [jobsPlugin({ jobs })],
			logger,
		}),
	)

	it('runs at most 20 runs at once, however many commits kick one', async () => {
		shut()
		await Promise.all(Array.from({ length: 50 }, async () => holding.enqueue()))
		await vi.waitFor(() => {
			expect(inFlight).toBe(20)
		})
		await new Promise((resolve) => setTimeout(resolve, 20))
		expect(peak).toBe(20)
		release()
		await runJobs()
		expect(held).toBe(50)
		expect(peak).toBe(20)
		expect(await JobsRun.count({}, M)).toBe(0)
	})

	it('runs the due rows past a slow one, which holds only its place', async () => {
		shut()
		await holding.enqueue({ after: hour })
		await Promise.all(
			Array.from({ length: 30 }, async () => quickly.enqueue({ after: hour })),
		)
		vi.setSystemTime(Date.now() + hour)
		// The poll's passes end while the slow run still holds its place.
		await passes(runningOf('the test'))
		await vi.waitFor(() => {
			expect(quick).toBe(30)
		})
		expect(held).toBe(0)
		release()
		await runJobs()
		expect(held).toBe(1)
	})
})

/**
 * Runs the row twice: once, then again by another instance after the lease;
 * the first ends first. Gives the rows left between their ends.
 */
async function twice(): Promise<number> {
	shut()
	await holding.enqueue({ after: hour })
	vi.setSystemTime(Date.now() + hour)
	const app = runningOf('the test')
	const [row] = await JobsRun.findMany({}, M)
	if (row === undefined) throw new Error('No row.')
	const first = start(app, row)
	await vi.waitFor(() => {
		expect(inFlight).toBe(1)
	})
	const ending = release
	shut()
	vi.setSystemTime(Date.now() + lease + 1)
	const second = start(app, row)
	await vi.waitFor(() => {
		expect(inFlight).toBe(2)
	})
	ending()
	expect(await first).toBe(true)
	const between = await JobsRun.count({}, M)
	release()
	expect(await second).toBe(true)
	return between
}
const outlived = {
	level: 'warn',
	message: 'The job holding outlived its lease: another instance took it over.',
}

describe('a run that outlived its lease', () => {
	testApplication(
		defineApp({
			database: memory(),
			models: [],
			plugins: [jobsPlugin({ jobs })],
			logger,
		}),
	)

	it('is ended by the instance that took it over (D-352)', async () => {
		// The row stays while the other instance holds it.
		expect(await twice()).toBe(1)
		expect(await JobsRun.count({}, M)).toBe(0)
		expect(lines).toStrictEqual([outlived])
		await runJobs()
	})

	it('counts the attempt of each instance that ran it (D-352)', async () => {
		late = true
		await twice()
		expect(await JobsRun.findMany({}, M)).toMatchObject([
			{ state: 'pending', attempts: 2, error: 'Late.' },
		])
		const again = {
			level: 'warn',
			message: 'The job holding failed: it runs again.',
		}
		expect(lines).toStrictEqual([again, outlived, again])
	})
})

describe('an instance whose database is down', () => {
	it('ends the poll and fails runJobs() when a run fails outside its job', async () => {
		const database = failing()
		const runs = quietRuns(
			defineApp({
				database,
				models: [],
				plugins: [jobsPlugin({ jobs })],
				logger,
			}),
		)
		if (runs === undefined) throw new Error('No runs.')
		const running = runs.on(database)
		await running.start()
		try {
			await Promise.all(
				Array.from({ length: 30 }, async () =>
					quickly.enqueue({ after: hour }),
				),
			)
			vi.setSystemTime(Date.now() + hour)
			down = true
			const app = runningOf('the test')
			// Neither spins on the rows it cannot claim.
			await passes(app)
			await expect(drain(app)).rejects.toThrow('runJobs could not run a job.')
			expect(lines).toContainEqual({
				level: 'error',
				message: 'A job could not run.',
			})
			expect(quick).toBe(0)
			down = false
			await drain(app)
			expect(quick).toBe(30)
		} finally {
			down = false
			await running.stop()
		}
	})
})

describe('a pass', () => {
	it('claims the unkeyed rows it reads with one write, a keyed one as it starts (D-427)', async () => {
		const database = failing()
		const runs = quietRuns(
			defineApp({
				database,
				models: [],
				plugins: [jobsPlugin({ jobs: [...jobs, once] })],
				logger,
			}),
		)
		if (runs === undefined) throw new Error('No runs.')
		const running = runs.on(database)
		await running.start()
		try {
			await Promise.all(
				Array.from({ length: 25 }, async () =>
					quickly.enqueue({ after: hour }),
				),
			)
			await once.enqueue({ after: hour })
			vi.setSystemTime(Date.now() + hour)
			writes = 0
			await drain(runningOf('the test'))
			expect(quick).toBe(26)
			// Two passes of 20 and 6 rows: a claim each, and 26 deletes; the
			// keyed row's claim and the release of its key.
			expect(writes).toBe(30)
		} finally {
			await running.stop()
		}
	})

	it('runs no row another instance claimed once the pass read it', async () => {
		const database = failing()
		const runs = quietRuns(
			defineApp({
				database,
				models: [],
				plugins: [jobsPlugin({ jobs })],
				logger,
			}),
		)
		if (runs === undefined) throw new Error('No runs.')
		const running = runs.on(database)
		await running.start()
		try {
			await Promise.all(
				Array.from({ length: 5 }, async () => quickly.enqueue({ after: hour })),
			)
			vi.setSystemTime(Date.now() + hour)
			meanwhile = async () => {
				const [row] = await JobsRun.findMany({ take: 1 }, M)
				const lockedUntil = new Date(Date.now() + lease)
				const where = { id: row?.id ?? '' }
				await JobsRun.update({ where, data: { lockedUntil } }, M)
			}
			await drain(runningOf('the test'))
			expect(quick).toBe(4)
			expect(await JobsRun.count({}, M)).toBe(1)
		} finally {
			await running.stop()
		}
	})

	it('runs the due rows whose places kicks took while it waited for one', async () => {
		const database = failing()
		const runs = quietRuns(
			defineApp({
				database,
				models: [],
				plugins: [jobsPlugin({ jobs })],
				logger,
			}),
		)
		if (runs === undefined) throw new Error('No runs.')
		const running = runs.on(database)
		await running.start()
		try {
			await Promise.all(
				Array.from({ length: 25 }, async () =>
					quickly.enqueue({ after: hour }),
				),
			)
			vi.setSystemTime(Date.now() + hour)
			const app = runningOf('the test')
			const rows = await JobsRun.findMany({ orderBy: [{ dueAt: 'asc' }] }, M)
			const poll = passes(app)
			// 20 commits kick a run between the pass's wait and its read.
			for (const row of rows.slice(0, 20)) void start(app, row)
			await poll
			await settled()
			expect(quick).toBe(25)
			expect(await JobsRun.count({}, M)).toBe(0)
		} finally {
			await running.stop()
		}
	})
})

describe('an instance that stops', () => {
	it('runs no row its pass read as it stopped: they stay due, unclaimed', async () => {
		const database = failing()
		const runs = quietRuns(
			defineApp({
				database,
				models: [],
				plugins: [jobsPlugin({ jobs })],
				logger,
			}),
		)
		if (runs === undefined) throw new Error('No runs.')
		const running = runs.on(database)
		await running.start()
		try {
			await Promise.all(
				Array.from({ length: 3 }, async () => quickly.enqueue({ after: hour })),
			)
			vi.setSystemTime(Date.now() + hour)
			meanwhile = async () => {
				close()
			}
			await passes(runningOf('the test'))
			await settled()
			expect(quick).toBe(0)
			const rows = await JobsRun.findMany({}, M)
			expect(rows.map((row) => [row.attempts, row.lockedUntil])).toEqual([
				[0, null],
				[0, null],
				[0, null],
			])
		} finally {
			await running.stop()
		}
	})

	it('drops the runs waiting for a place: their rows stay due', async () => {
		const database = kept()
		const runs = quietRuns(
			defineApp({
				database,
				models: [],
				plugins: [jobsPlugin({ jobs })],
				logger,
			}),
		)
		if (runs === undefined) throw new Error('No runs.')
		const first = runs.on(database)
		await first.start()
		shut()
		await Promise.all(Array.from({ length: 25 }, async () => holding.enqueue()))
		await vi.waitFor(() => {
			expect(inFlight).toBe(20)
		})
		const stopped = first.stop()
		release()
		await stopped
		expect(held).toBe(20)
		const second = runs.on(database)
		await second.start()
		// The next instance's first poll runs them.
		await vi.waitFor(() => {
			expect(held).toBe(25)
		})
		await second.stop()
	})
})
