// Claims at once (D-221): instances that read the same due row each run it
// only when their conditional update counted it, so each run runs once; the
// runs of a key run one at a time (D-365); a run an enqueue joins waits for
// its commit.
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { Client } from 'pg'
import { z } from 'zod'
import { defineApp, transaction } from 'ultimabase'
import { apart, quietRuns } from 'ultimabase/internal'
import { defineJob, jobsPlugin } from './index.ts'
import { JobsRun, M } from './model.ts'
import { drain, passes, settled, start } from './runner.ts'
import { runningOf } from './state.ts'
import { database, urls } from './test/postgres.ts'

const ran = new Map<string, number>()
const counted = defineJob({
	name: 'counted',
	// Long enough that the other instances read the row while it runs.
	run: async ({ id }) => {
		ran.set(id, (ran.get(id) ?? 0) + 1)
		await new Promise((resolve) => setTimeout(resolve, 20))
	},
})

// The runs of each account running, and whether two of one ran at once.
const active = new Map<string, number>()
let overlapped = false
const serial = defineJob({
	name: 'serial',
	input: z.object({ account: z.string() }),
	key: ({ account }) => account,
	run: async ({ id, input }) => {
		const count = (active.get(input.account) ?? 0) + 1
		if (count > 1) overlapped = true
		active.set(input.account, count)
		ran.set(id, (ran.get(id) ?? 0) + 1)
		await new Promise((resolve) => setTimeout(resolve, 20))
		active.set(input.account, count - 1)
	},
})

/** Starts an application on a fresh schema of `url`; stops it after `test`. */
async function on(url: string, test: () => Promise<void>): Promise<void> {
	ran.clear()
	const runs = quietRuns(
		defineApp({
			database: database(url, `t_${randomUUID().replaceAll('-', '')}`),
			models: [],
			plugins: [jobsPlugin({ jobs: [counted, serial] })],
		}),
	)
	if (runs === undefined) throw new Error('No runs.')
	const running = runs.on(runs.declared)
	await running.start()
	try {
		await test()
	} finally {
		vi.useRealTimers()
		await running.stop()
	}
}

for (const url of urls) {
	it(`runs each run once when instances claim at once on ${new URL(url).host}`, async () => {
		await on(url, async () => {
			// Due in an hour, so no run starts at its commit, however long the
			// writes take; then the clock, the date alone, moves past it.
			await Promise.all(
				Array.from({ length: 30 }, async () =>
					counted.enqueue({ after: 60 * 60 * 1000 }),
				),
			)
			vi.useFakeTimers({ toFake: ['Date'] })
			vi.setSystemTime(Date.now() + 60 * 60 * 1000)
			const app = runningOf('the test')
			// Three instances that read the same due rows claim each at once.
			const rows = await JobsRun.findMany({ select: { id: true } }, M)
			expect(rows).toHaveLength(30)
			const claims = rows.flatMap(({ id }) => [id, id, id])
			const won = await Promise.all(
				claims.map(async (id) => start(app, { id, key: null })),
			)
			expect(won.filter(Boolean)).toHaveLength(30)
			await drain(app)
			expect(ran.size).toBe(30)
			expect([...ran.values()].every((times) => times === 1)).toBe(true)
			expect(await JobsRun.count({}, M)).toBe(0)
		})
	})

	it(`runs the runs of a key one at a time when instances claim at once on ${new URL(url).host}`, async () => {
		await on(url, async () => {
			const dueAt = new Date(Date.now() + 60 * 60 * 1000)
			const data = (account: string) => {
				const input: unknown = { account }
				return {
					job: 'serial',
					input,
					key: JSON.stringify(['serial', account]),
					state: 'pending',
					dueAt,
					attempts: 0,
				}
			}
			// Rows a waiting run did not take: enqueued one by one as each ran.
			for (const account of ['a', 'a', 'a', 'a', 'a', 'b', 'b', 'b']) {
				await JobsRun.create({ data: data(account) }, M)
			}
			vi.useFakeTimers({ toFake: ['Date'] })
			vi.setSystemTime(Date.now() + 60 * 60 * 1000)
			const app = runningOf('the test')
			const rows = await JobsRun.findMany(
				{ select: { id: true, key: true } },
				M,
			)
			// Three instances that read the same due rows claim each at once.
			await Promise.all(
				rows
					.flatMap((row) => [row, row, row])
					.map(async (row) => start(app, row)),
			)
			await drain(app)
			expect(overlapped).toBe(false)
			expect(ran.size).toBe(8)
			expect([...ran.values()].every((times) => times === 1)).toBe(true)
			expect(await JobsRun.count({}, M)).toBe(0)
		})
	})

	it(`runs a run an enqueue joins only once the enqueue commits on ${new URL(url).host}`, async () => {
		await on(url, async () => {
			const hour = 60 * 60 * 1000
			await serial.enqueue({ account: 'a' }, { after: hour })
			vi.useFakeTimers({ toFake: ['Date'] })
			vi.setSystemTime(Date.now() + hour)
			const app = runningOf('the test')
			const [row] = await JobsRun.findMany(
				{ select: { id: true, key: true } },
				M,
			)
			if (row === undefined) throw new Error('No row.')
			let claimed: Promise<boolean> = Promise.resolve(false)
			await transaction(async () => {
				// Due later than the waiting run, the join keeps its due time.
				await serial.enqueue({ account: 'a' }, { after: hour })
				// Another instance claims the waiting run before the commit.
				claimed = apart(async () => start(app, row))
				await new Promise((resolve) => setTimeout(resolve, 200))
				expect(ran.size).toBe(0)
			})
			expect(await claimed).toBe(true)
			await drain(app)
			expect(ran.size).toBe(1)
		})
	})

	it(`starts a run that waits for a transaction once, however many passes read it on ${new URL(url).host}`, async () => {
		await on(url, async () => {
			const hour = 60 * 60 * 1000
			await serial.enqueue({ account: 'a' }, { after: hour })
			vi.useFakeTimers({ toFake: ['Date'] })
			vi.setSystemTime(Date.now() + hour)
			const app = runningOf('the test')
			const admin = new Client({ connectionString: url })
			await admin.connect()
			try {
				let polled: Promise<void> = Promise.resolve()
				await transaction(async () => {
					await serial.enqueue({ account: 'a' }, { after: hour })
					polled = apart(async () => passes(app))
					// Every pass that starts it again holds a connection more.
					await new Promise((resolve) => setTimeout(resolve, 300))
					const { rows } = await admin.query<{ waiting: number }>(
						`select count(*)::int as waiting from pg_stat_activity
						where wait_event_type = 'Lock' and query like '%"holding"%'`,
					)
					expect(rows).toStrictEqual([{ waiting: 1 }])
				})
				await polled
				await settled()
				expect([...ran.values()]).toStrictEqual([1])
			} finally {
				await admin.end()
			}
		})
	})
}
