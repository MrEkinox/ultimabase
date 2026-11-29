// jobs (D-221): a create whose hook enqueues a run, beside the same create
// whose hook does nothing, and the runner's cost per run of a due batch.
import { defineJob, jobsPlugin } from '@ultimabase/jobs'
import { allow, defineApp, defineModel, transaction } from 'ultimabase'
import { runJobs } from '../../packages/testing/src/run-jobs.ts'
import type { Suite } from './shared.ts'
import { M, waited } from './shared.ts'

const hour = 60 * 60 * 1000
const noop = defineJob({ name: 'bench.noop', run: () => undefined })

const Later = defineModel({
	name: 'Later',
	fields: (f) => ({ text: f.string() }),
}).with({
	access: allow.public,
	hooks: { afterCreate: async () => noop.enqueue({ after: hour }) },
})
const Now = defineModel({
	name: 'Now',
	fields: (f) => ({ text: f.string() }),
}).with({
	access: allow.public,
	hooks: { afterCreate: async () => noop.enqueue() },
})

const PlainLater = defineModel({
	name: 'Later',
	fields: (f) => ({ text: f.string() }),
}).with({ access: allow.public, hooks: { afterCreate: async () => {} } })
const PlainNow = defineModel({
	name: 'Now',
	fields: (f) => ({ text: f.string() }),
}).with({ access: allow.public, hooks: { afterCreate: async () => {} } })

const names = {
	later: 'create, its hook enqueuing a run in an hour',
	now: 'create, its hook enqueuing a run due now, until it ran',
} as const

const data = { text: 'hi' }
const batch = 20
/** In ms, how long a batch's runs wait. */
const delay = 50

/**
 * Enqueues a batch whose runs are due once it committed: a run due at its
 * commit starts then, on its own. A batch that committed too late runs, and
 * another is enqueued. Resolves once every run is due.
 */
async function batched(): Promise<string> {
	for (let tries = 0; tries < 10; tries += 1) {
		const due = Date.now() + delay
		await transaction(async () => {
			for (let index = 0; index < batch; index += 1) {
				await noop.enqueue({ after: delay })
			}
		})
		if (Date.now() < due) {
			// The last run enqueued is due by then too.
			await waited(delay + 1)
			return ''
		}
		await waited(delay + 1)
		await runJobs()
	}
	throw new Error(`No batch of ${batch} runs committed within ${delay} ms.`)
}

export const jobsSuite: Suite = {
	plugin: 'jobs',
	with: {
		app: (database, logger) =>
			defineApp({
				database,
				plugins: [jobsPlugin({ jobs: [noop] })],
				models: [Later, Now],
				logger,
			}),
		cases: async () => [
			{
				name: names.later,
				run: async () => Later.create({ data }, M),
			},
			{
				name: names.now,
				run: async () => {
					await Now.create({ data }, M)
					await runJobs()
				},
			},
			{
				name: `runJobs(), ${batch} due runs, per run`,
				per: batch,
				prepare: batched,
				run: async () => runJobs(),
			},
		],
	},
	without: {
		app: (database, logger) =>
			defineApp({ database, models: [PlainLater, PlainNow], logger }),
		cases: async () => [
			{
				name: names.later,
				run: async () => PlainLater.create({ data }, M),
			},
			{
				name: names.now,
				run: async () => PlainNow.create({ data }, M),
			},
		],
	},
}
