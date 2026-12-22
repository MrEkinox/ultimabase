// revenuecat (D-460, D-465): one webhook event and the sync its job runs,
// on the fake RevenueCat project: no key, no network. `revenueCat.grant`
// and `revenueCat.spend` are the credits ledger's, measured by its suite.
import { httpPlugin } from '@ultimabase/http'
import { jobsPlugin } from '@ultimabase/jobs'
import {
	defineBalance,
	defineCredit,
	defineCreditHistory,
	defineProduct,
	defineSubscription,
	revenueCatPlugin,
} from '@ultimabase/revenuecat'
import type { CustomerEvent } from '@ultimabase/revenuecat/testing'
import { fakeRevenueCat, postEvent } from '@ultimabase/revenuecat/testing'
import { allow, defineApp, defineEnum, defineModel } from 'ultimabase'
import { runJobs } from '../../packages/testing/src/run-jobs.ts'
import type { Suite } from './shared.ts'
import { M } from './shared.ts'

const User = defineModel({
	name: 'User',
	fields: (f) => ({ email: f.string() }),
})
const Plan = defineEnum('Plan', ['pro'])
const Period = defineEnum('Period', ['monthly'])
const Subscription = defineSubscription({
	name: 'Subscription',
	payer: () => User,
	product: Plan,
	price: Period,
}).with({ access: { read: allow.public } })
const Balance = defineBalance({
	name: 'Balance',
	owner: () => User,
}).with({ access: { read: allow.public } })
const CreditHistory = defineCreditHistory({
	name: 'CreditHistory',
	owner: () => User,
}).with({ access: { read: allow.public } })

const gems = defineCredit({ key: 'gems' })
const pro = defineProduct({
	key: 'pro',
	prices: { monthly: { ids: ['pro_month'], gives: [gems(100)] } },
})

const day = 24 * 60 * 60 * 1000
const fake = fakeRevenueCat()
fake.products.push({
	id: 'prod_pro_month',
	store_identifier: 'pro_month',
	type: 'subscription',
	state: 'active',
})
fake.entitlements.push({ id: 'entl_premium', lookup_key: 'premium' })

let events = 0

/** Records an event of `customer` at the fake, and posts it to `origin`. */
async function delivered(
	origin: string,
	customer: string,
	type: string,
	body: CustomerEvent['body'] = {},
): Promise<void> {
	events += 1
	const one = {
		id: `evt_${String(events)}`,
		type,
		body: {
			app_user_id: customer,
			environment: 'PRODUCTION',
			store: 'APP_STORE',
			...body,
		},
	}
	fake.customer(customer).events.push(one)
	const payload = JSON.stringify({
		api_version: '1.0',
		event: { ...one.body, id: one.id, type },
	})
	const answer = await postEvent(origin, payload, {
		secret: fake.webhookSecret,
	})
	if (answer.status !== 200) {
		throw new Error(`The webhook answered ${String(answer.status)}.`)
	}
	await runJobs()
}

export const revenueCatSuite: Suite = {
	plugin: 'revenuecat',
	with: {
		app: (database, logger) => {
			const app = defineApp({
				database,
				models: [User, Subscription, Balance, CreditHistory],
				plugins: [
					httpPlugin({ port: 0 }),
					jobsPlugin({ jobs: [] }),
					revenueCatPlugin({
						projectId: fake.projectId,
						keys: { secret: fake.secret, webhook: fake.webhookSecret },
						products: [pro],
					}),
				],
				logger,
			})
			return { start: async () => app.start(), stop: async () => app.stop() }
		},
		cases: async ({ origin }) => {
			const payer = await User.create({ data: { email: 'ada@example.com' } }, M)
			const now = Date.now()
			const held = {
				id: `sub_${payer.id}`,
				customer_id: payer.id,
				product_id: 'prod_pro_month',
				starts_at: now - day,
				current_period_ends_at: now + 29 * day,
				ends_at: null,
				gives_access: true,
				auto_renewal_status: 'will_renew',
				status: 'active',
				entitlements: ['premium'],
				environment: 'production',
				store: 'app_store',
				store_subscription_identifier: 'tx_0',
				next_product_id: null,
				management_url: 'https://apps.apple.com/account/subscriptions',
			} as const
			const { subscriptions } = fake.customer(payer.id)
			subscriptions.push(held)
			const paid = { product_id: 'pro_month', price: 9.99 } as const
			await delivered(origin, payer.id, 'INITIAL_PURCHASE', {
				...paid,
				transaction_id: 'tx_0',
				price_in_purchased_currency: 9.99,
				currency: 'EUR',
				period_type: 'NORMAL',
			})
			let renewals = 0
			return [
				{
					name: 'webhook, an event that changes nothing, until its job ran',
					run: async () => delivered(origin, payer.id, 'SUBSCRIBER_ALIAS'),
				},
				{
					name: 'webhook, a renewal that gives credits, until its job ran',
					prepare: async () => {
						renewals += 1
						const transaction = `tx_${String(renewals)}`
						subscriptions[0] = {
							...held,
							current_period_ends_at: now + (29 + renewals * 30) * day,
							store_subscription_identifier: transaction,
						}
						return transaction
					},
					run: async (transaction) =>
						delivered(origin, payer.id, 'RENEWAL', {
							...paid,
							transaction_id: transaction,
							price_in_purchased_currency: 9.99,
							currency: 'EUR',
							period_type: 'NORMAL',
						}),
				},
			]
		},
	},
}
