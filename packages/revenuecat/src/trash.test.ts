// A payer under soft delete (D-503): in the trash it keeps its RevenueCat
// customer and its subscription, and is synced once it comes back.
import { httpPlugin } from '@ultimabase/http'
import { jobsPlugin } from '@ultimabase/jobs'
import { softDelete, softDeletePlugin } from '@ultimabase/soft-delete'
import { runJobs, testApplication } from '@ultimabase/testing'
import { defineApp, defineModel, memory } from 'ultimabase'
import { afterEach, expect, it, vi } from 'vitest'
import {
	defineBalance,
	defineCreditHistory,
	defineSubscription,
} from './billing.ts'
import { revenueCat } from './calls.ts'
import { closeJob, eventJob } from './jobs.ts'
import { RevenueCatCustomer, RevenueCatEvent } from './models.ts'
import { revenueCatPlugin } from './plugin.ts'
import type { Line } from './test/app.ts'
import {
	fakeProject,
	loggerOf,
	M,
	Period,
	Plan,
	pro,
	subscription,
} from './test/app.ts'

const Team = defineModel({
	name: 'Team',
	fields: (f) => ({ name: f.string() }),
	use: [softDelete()],
})
const TeamPlan = defineSubscription({
	name: 'TeamPlan',
	payer: () => Team,
	product: Plan,
	price: Period,
})
const fake = fakeProject()
const lines: Line[] = []
const app = defineApp({
	database: memory(),
	models: [
		Team,
		TeamPlan,
		defineBalance({ name: 'TeamBalance', owner: () => Team }),
		defineCreditHistory({ name: 'TeamHistory', owner: () => Team }),
	],
	plugins: [
		httpPlugin(),
		jobsPlugin({ jobs: [] }),
		softDeletePlugin(),
		revenueCatPlugin({
			projectId: fake.projectId,
			keys: { secret: fake.secret, webhook: fake.webhookSecret },
			products: [pro],
		}),
	],
	logger: loggerOf(lines),
})
testApplication(app)
afterEach(() => {
	vi.useRealTimers()
})

it('keeps the customer of a payer in the trash, synced once it is back', async () => {
	const team = await Team.create({ data: { name: 'Lovelace' } }, M)
	const held = subscription(team.id, 'pro_month', { store: 'rc_billing' })
	const { subscriptions } = fake.customer(team.id)
	subscriptions.push(held)
	await revenueCat.sync(team)
	await Team.delete({ where: { id: team.id } }, M)
	await closeJob.enqueue({ payer: team.id })
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(Date.now() + 61 * 60 * 1000)
	await runJobs()
	expect(fake.customers.has(team.id)).toBe(true)
	expect(subscriptions).toMatchObject([{ auto_renewal_status: 'will_renew' }])

	// An event about it waits for the payer's return.
	subscriptions[0] = { ...held, auto_renewal_status: 'will_not_renew' }
	const customers = JSON.stringify([team.id])
	const data = { revenueCatId: 'trashed', type: 'CANCELLATION', customers }
	const { id } = await RevenueCatEvent.create({ data }, M)
	await eventJob.enqueue({ event: id })
	await runJobs()

	// Until then, no hour begins another sync.
	const { syncsBegun } = await RevenueCatCustomer.findFirstOrThrow({}, M)
	vi.setSystemTime(Date.now() + 61 * 60 * 1000)
	await runJobs()
	expect(await RevenueCatCustomer.findMany({}, M)).toMatchObject([
		{ syncsBegun },
	])

	await Team.restore({ where: { id: team.id } }, M)
	vi.setSystemTime(Date.now() + 61 * 60 * 1000)
	await runJobs()
	const where = { payer: { is: { id: team.id } } }
	expect(await TeamPlan.findMany({ where }, M)).toMatchObject([
		{ status: 'active', willRenew: false },
	])
	expect(lines).toStrictEqual([])
})
