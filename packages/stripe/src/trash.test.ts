// A payer under soft delete (D-503): in the trash it keeps its Stripe
// customer and its subscription, and is synced once it comes back.
import { httpPlugin } from '@ultimabase/http'
import { jobsPlugin } from '@ultimabase/jobs'
import { softDelete, softDeletePlugin } from '@ultimabase/soft-delete'
import { runJobs, testApplication } from '@ultimabase/testing'
import { defineApp, defineModel, memory } from 'ultimabase'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import {
	defineBalance,
	defineCreditHistory,
	defineSubscription,
} from './billing.ts'
import { stripe } from './index.ts'
import { closeJob } from './jobs.ts'
import { StripeCustomer } from './models.ts'
import { stripePayer, stripePlugin } from './plugin.ts'
import type { Line } from './test/billing-app.ts'
import { loggerOf, M, Period, Plan, pro, urls } from './test/billing-app.ts'
import { fakeStripe } from './testing.ts'

const Company = defineModel({
	name: 'Company',
	fields: (f) => ({ name: f.string() }),
	use: [softDelete(), stripePayer()],
})
const CompanyPlan = defineSubscription({
	name: 'CompanyPlan',
	payer: () => Company,
	product: Plan,
	price: Period,
})
const CompanyBalance = defineBalance({
	name: 'CompanyBalance',
	owner: () => Company,
})
const fake = fakeStripe()
const lines: Line[] = []
const app = defineApp({
	database: memory(),
	models: [
		Company,
		CompanyPlan,
		CompanyBalance,
		defineCreditHistory({ name: 'CompanyHistory', owner: () => Company }),
	],
	plugins: [
		httpPlugin(),
		jobsPlugin({ jobs: [] }),
		softDeletePlugin(),
		stripePlugin({
			keys: { secret: fake.secret, webhook: fake.webhookSecret },
			currency: 'eur',
			products: [pro],
			portal: { returnUrl: 'https://app.test/account' },
		}),
	],
	logger: loggerOf(lines),
})
const test = testApplication(app)
beforeAll(() => {
	vi.stubEnv('NODE_ENV', 'development')
})
afterEach(() => {
	vi.useRealTimers()
})

it('keeps the customer of a payer in the trash, synced once it is back', async () => {
	const company = await Company.create({ data: { name: 'Lovelace' } }, M)
	const bought = { product: pro, price: 'monthly' } as const
	const url = await stripe.checkout({ payer: company, ...bought, ...urls })
	const subscription = fake.pay(url)
	await fake.deliver(test.url)
	await runJobs()
	await Company.delete({ where: { id: company.id } }, M)
	await closeJob.enqueue({ model: 'Company', payer: company.id })
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(Date.now() + 61 * 60 * 1000)
	await runJobs()
	const customer = fake.subscriptions.get(subscription)?.customerId ?? ''
	expect(fake.customers.get(customer)?.deleted).toBe(false)
	expect(await StripeCustomer.count({}, M)).toBe(1)

	// Its renewal waits for the payer's return.
	fake.renew(subscription)
	await fake.deliver(test.url)
	await runJobs()

	// Until then, once Stripe's list of events is read, no hour begins a sync.
	vi.setSystemTime(Date.now() + 61 * 60 * 1000)
	await runJobs()
	const { syncsBegun } = await StripeCustomer.findFirstOrThrow({}, M)
	vi.setSystemTime(Date.now() + 61 * 60 * 1000)
	await runJobs()
	expect(await StripeCustomer.findMany({}, M)).toMatchObject([{ syncsBegun }])

	await Company.restore({ where: { id: company.id } }, M)
	vi.setSystemTime(Date.now() + 61 * 60 * 1000)
	await runJobs()
	const renewed = fake.subscriptions.get(subscription)?.currentPeriodEnd
	expect(await CompanyPlan.findMany({}, M)).toMatchObject([
		{ status: 'active', currentPeriodEnd: renewed },
	])
	expect(await CompanyBalance.findMany({}, M)).toMatchObject([{ amount: 200 }])
	expect(lines).toStrictEqual([])
})
