// Recurring jobs (D-221) on `memory()`: one row each, synced at startup; a
// missed occurrence runs once; a failure is logged and the next occurrence
// runs; cron patterns follow their time zone across daylight saving.
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest'
import { runJobs, testApplication } from '@ultimabase/testing'
import type { Logger } from 'ultimabase'
import { defineApp, memory } from 'ultimabase'
import { quietRuns } from 'ultimabase/internal'
import type { JobsOptions } from './index.ts'
import { defineJob, jobsPlugin } from './index.ts'
import { JobsRun, M } from './model.ts'
import { drain, passes, schedule, settled } from './runner.ts'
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

const ran: string[] = []
let failing = false
const minute = 60 * 1000
const hourly = defineJob({
	name: 'hourly',
	every: 60 * minute,
	run: () => {
		if (failing) throw new Error('Down.')
		ran.push(new Date().toISOString())
	},
})
const nightly = defineJob({
	name: 'nightly',
	cron: '30 2 * * *',
	timeZone: 'Europe/Paris',
	run: () => {
		ran.push(new Date().toISOString())
	},
})

/** The rows of `JobsRun`, by name. */
const rows = () => JobsRun.findMany({ orderBy: [{ job: 'asc' }] }, M)

const monday = new Date('2027-01-04T08:00:00Z')
/** The clock at the start of each test, which a describe may move. */
let now = monday
beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(now)
	ran.length = 0
	lines.length = 0
	failing = false
})
afterEach(() => {
	vi.useRealTimers()
	now = monday
})

describe('a recurring job', () => {
	testApplication(
		defineApp({
			database: memory(),
			models: [],
			plugins: [jobsPlugin({ jobs: [hourly, nightly] })],
			logger,
		}),
	)

	it('has one row, due at its first occurrence', async () => {
		expect(await rows()).toMatchObject([
			{
				job: 'hourly',
				recurring: 'hourly',
				schedule: 'every 3600000',
				input: null,
				dueAt: new Date('2027-01-04T09:00:00Z'),
				attempts: 0,
			},
			{
				job: 'nightly',
				recurring: 'nightly',
				schedule: 'cron "30 2 * * *" "Europe/Paris"',
				dueAt: new Date('2027-01-05T01:30:00Z'),
			},
		])
	})

	it('runs on its cadence', async () => {
		await runJobs()
		expect(ran).toStrictEqual([])
		vi.setSystemTime(new Date('2027-01-04T09:00:00Z'))
		await runJobs()
		expect(ran).toStrictEqual(['2027-01-04T09:00:00.000Z'])
		const [row] = await rows()
		expect(row?.dueAt).toStrictEqual(new Date('2027-01-04T10:00:00Z'))
	})

	it('runs a missed occurrence once', async () => {
		vi.setSystemTime(new Date('2027-01-04T13:20:00Z'))
		await runJobs()
		expect(ran).toStrictEqual(['2027-01-04T13:20:00.000Z'])
		const [row] = await rows()
		// The next after now, on its cadence from now.
		expect(row?.dueAt).toStrictEqual(new Date('2027-01-04T14:20:00Z'))
	})

	it('logs a failure, and runs its next occurrence', async () => {
		failing = true
		vi.setSystemTime(new Date('2027-01-04T09:00:00Z'))
		await runJobs()
		expect(lines).toStrictEqual([
			{ level: 'error', message: 'The job hourly failed.' },
		])
		const [row] = await rows()
		expect(row).toMatchObject({
			state: 'pending',
			attempts: 0,
			error: 'Down.',
			dueAt: new Date('2027-01-04T10:00:00Z'),
		})
		failing = false
		vi.setSystemTime(new Date('2027-01-04T10:00:00Z'))
		await runJobs()
		expect(await rows()).toMatchObject([{ error: null }, {}])
	})

	it('runs on past the attempts of a job that fails', async () => {
		for (let run = 1; run <= 12; run++) {
			vi.setSystemTime(monday.getTime() + run * 60 * minute)
			await runJobs()
		}
		expect(ran).toHaveLength(12)
	})

	it('has its rows synced by instances starting at once (D-352)', async () => {
		const app = runningOf('the test')
		await JobsRun.deleteMany({ where: { job: 'hourly' } }, M)
		const gone = { job: 'gone', recurring: 'gone', state: 'pending' }
		await JobsRun.create(
			{ data: { ...gone, dueAt: new Date(), attempts: 0 } },
			M,
		)
		await Promise.all([schedule(app), schedule(app), schedule(app)])
		expect(await rows()).toMatchObject([{ job: 'hourly' }, { job: 'nightly' }])
		// Any other refusal stops the start.
		const record = app.jobs.get('hourly')
		if (record === undefined) throw new Error('No hourly.')
		const broken = { ...record, name: 'broken', schedule: 'every NaN' }
		const jobs = new Map([['broken', broken]])
		await expect(schedule({ ...app, jobs })).rejects.toMatchObject({
			code: 'VALIDATION_FAILED',
		})
	})
})

describe('a cron pattern across daylight saving', () => {
	testApplication(
		defineApp({
			database: memory(),
			models: [],
			plugins: [jobsPlugin({ jobs: [nightly] })],
			logger,
		}),
	)

	describe('spring forward', () => {
		beforeAll(() => {
			// Midnight in Paris, the night clocks go from 2:00 to 3:00.
			now = new Date('2027-03-27T23:00:00Z')
		})

		it('runs a skipped time at the first valid time after the gap', async () => {
			const [row] = await rows()
			expect(row?.dueAt).toStrictEqual(new Date('2027-03-28T01:00:00Z'))
		})
	})

	describe('fall back', () => {
		beforeAll(() => {
			// Midnight in Paris, the night clocks go from 3:00 back to 2:00.
			now = new Date('2027-10-30T22:00:00Z')
		})

		it('runs a repeated time once', async () => {
			const [row] = await rows()
			expect(row?.dueAt).toStrictEqual(new Date('2027-10-31T00:30:00Z'))
			vi.setSystemTime(row?.dueAt ?? 0)
			await runJobs()
			const [next] = await rows()
			// Not 01:30 UTC, the second 2:30 of the night: the next night's.
			expect(next?.dueAt).toStrictEqual(new Date('2027-11-01T01:30:00Z'))
		})
	})
})

/** What the start of a version whose `sync` runs every minute does. */
async function deploy(): Promise<void> {
	const app = runningOf('the test')
	const record = app.jobs.get('sync')
	if (record === undefined) throw new Error('No sync.')
	const next = { ...record, schedule: `every ${minute}` }
	await schedule({ ...app, jobs: new Map([['sync', next]]) })
}

describe('a recurring row a newer version re-timed (D-485)', () => {
	let started = false
	let open: (() => void) | undefined
	let gate = Promise.resolve()
	const yearly = defineJob({
		name: 'sync',
		cron: '0 8 1 1 *',
		run: async () => {
			started = true
			await gate
			if (failing) throw new Error('Down.')
		},
	})
	testApplication(
		defineApp({
			database: memory(),
			models: [],
			plugins: [jobsPlugin({ jobs: [yearly] })],
			logger,
		}),
	)
	beforeEach(() => {
		started = false
		gate = Promise.resolve()
	})
	afterEach(() => {
		open?.()
	})

	it.each([false, true])(
		'keeps its new cadence when the old version runs it (failing: %s)',
		async (fails) => {
			failing = fails
			await deploy()
			vi.setSystemTime(monday.getTime() + minute)
			await drain(runningOf('the test'))
			expect(started).toBe(true)
			const dueAt = new Date(monday.getTime() + 2 * minute)
			const stored = { schedule: `every ${minute}`, dueAt }
			expect(await rows()).toMatchObject([stored])
		},
	)

	it.each([false, true])(
		'keeps its new due time when the old version was running it (failing: %s)',
		async (fails) => {
			failing = fails
			gate = new Promise((resolve) => {
				open = resolve
			})
			const [row] = await rows()
			vi.setSystemTime(row?.dueAt ?? 0)
			const pass = passes(runningOf('the test'))
			await vi.waitFor(() => {
				expect(started).toBe(true)
			})
			// Waiting moved the clock.
			const dueAt = new Date(Date.now() + minute)
			await deploy()
			open?.()
			await pass
			await settled()
			const freed = { attempts: 0, lockedUntil: null }
			expect(await rows()).toMatchObject([{ dueAt, ...freed }])
			expect(lines.map(({ level }) => level)).toStrictEqual(
				fails ? ['error'] : [],
			)
		},
	)
})

describe('the recurring rows at startup', () => {
	it('are created, re-timed when their schedule changed, and deleted when undeclared', async () => {
		const database = kept()
		const runOf = (jobs: JobsOptions['jobs']) => {
			const runs = quietRuns(
				defineApp({
					database,
					models: [],
					plugins: [jobsPlugin({ jobs })],
					logger,
				}),
			)
			if (runs === undefined) throw new Error('No runs.')
			return runs.on(database)
		}
		const first = runOf([hourly, nightly])
		await first.start()
		await first.stop()

		vi.setSystemTime(new Date('2027-01-04T08:30:00Z'))
		const everyHalfHour = defineJob({
			name: 'hourly',
			every: 30 * minute,
			run: () => undefined,
		})
		const weekly = defineJob({
			name: 'weekly',
			cron: '0 9 * * 1',
			run: () => undefined,
		})
		const second = runOf([everyHalfHour, weekly])
		await second.start()
		expect(await rows()).toMatchObject([
			{
				job: 'hourly',
				schedule: 'every 1800000',
				dueAt: new Date('2027-01-04T09:00:00Z'),
			},
			{
				job: 'weekly',
				schedule: 'cron "0 9 * * 1" "UTC"',
				// 4 January 2027 is a Monday.
				dueAt: new Date('2027-01-04T09:00:00Z'),
			},
		])
		await second.stop()

		// The same schedule keeps its due time.
		vi.setSystemTime(new Date('2027-01-04T08:45:00Z'))
		const third = runOf([everyHalfHour, weekly])
		await third.start()
		const [row] = await rows()
		expect(row?.dueAt).toStrictEqual(new Date('2027-01-04T09:00:00Z'))
		// One an older version turned failed is pending again (D-352).
		const failed = { state: 'failed', attempts: 1 }
		await JobsRun.updateMany({ where: { job: 'weekly' }, data: failed }, M)
		await third.stop()
		const fourth = runOf([everyHalfHour, weekly])
		await fourth.start()
		expect(await rows()).toMatchObject([
			{ job: 'hourly', state: 'pending', attempts: 0 },
			{
				job: 'weekly',
				state: 'pending',
				attempts: 0,
				dueAt: new Date('2027-01-04T09:00:00Z'),
			},
		])
		await fourth.stop()
	})

	// Their rows wait forever, and each poll reads past them.
	it('name the jobs whose runs wait and that no longer are declared', async () => {
		const database = kept()
		const runs = quietRuns(
			defineApp({
				database,
				models: [],
				plugins: [jobsPlugin({ jobs: [hourly] })],
				logger,
			}),
		)
		if (runs === undefined) throw new Error('No runs.')
		const first = runs.on(database)
		await first.start()
		const run = { job: 'gone', dueAt: now, attempts: 0 }
		for (const state of ['pending', 'pending', 'failed']) {
			await JobsRun.create({ data: { ...run, state } }, M)
		}
		await first.stop()
		lines.length = 0
		const second = runs.on(database)
		await second.start()
		await second.stop()
		expect(lines).toStrictEqual([
			{
				level: 'warn',
				message:
					'The job gone has 2 runs waiting, and is not declared: they run once a version declaring it does.',
			},
		])
	})
})

describe('the poll', () => {
	it('runs at startup what was due while no instance ran', async () => {
		const database = kept()
		const runs = quietRuns(
			defineApp({
				database: memory(),
				models: [],
				plugins: [jobsPlugin({ jobs: [hourly] })],
				logger,
			}),
		)
		if (runs === undefined) throw new Error('No runs.')
		const first = runs.on(database)
		await first.start()
		await first.stop()
		vi.setSystemTime(new Date('2027-01-04T09:05:00Z'))
		const second = runs.on(database)
		await second.start()
		// The first poll needs no runJobs(); waitFor moves the faked clock.
		await vi.waitFor(() => {
			expect(ran).toHaveLength(1)
		})
		await second.stop()
	})
})
