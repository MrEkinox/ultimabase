// An application that sells through RevenueCat, on a fake project: a user
// subscribes in a store, buys gem packs, and keeps a balance of gems.
import { graphqlPlugin } from '@ultimabase/graphql'
import { httpPlugin } from '@ultimabase/http'
import { jobsPlugin } from '@ultimabase/jobs'
import { restPlugin } from '@ultimabase/rest'
import type { TestApplication } from '@ultimabase/testing'
import { testApplication } from '@ultimabase/testing'
import type { Logger } from 'ultimabase'
import {
	allow,
	defineApp,
	defineEnum,
	defineModel,
	master,
	memory,
} from 'ultimabase'
import { afterEach, expect } from 'vitest'
import { auditBalances } from '@ultimabase/credits/internal'
import { defineCredit } from '@ultimabase/credits'
import type { CustomerEvent, Purchase, Subscription } from '../api.ts'
import {
	defineBalance,
	defineCreditHistory,
	definePurchase,
	defineSubscription,
} from '../billing.ts'
import type { RevenueCatOptions } from '../plugin.ts'
import { revenueCatPlugin } from '../plugin.ts'
import { defineProduct } from '../product.ts'
import type { FakeRevenueCat } from '../testing.ts'
import { fakeRevenueCat, postEvent } from '../testing.ts'

export const M = { as: master }

export const User = defineModel({
	name: 'User',
	fields: (f) => ({ email: f.string() }),
}).with({
	access: {
		read: allow.public,
		delete: ({ caller, where }) =>
			caller.kind === 'user' && where({ id: { equals: caller.user.id } }),
	},
})
/** How many rows the plugin updated, by model: a hook counts them. */
export const updated = { subscriptions: 0, purchases: 0 }
export const Plan = defineEnum('Plan', ['pro', 'legacy'])
export const Period = defineEnum('Period', ['monthly', 'yearly'])
export const Access = defineEnum('Access', ['premium'])
export const Pack = defineEnum('Pack', ['gemPack'])
export const Subscriptions = defineSubscription({
	name: 'Subscription',
	payer: () => User,
	product: Plan,
	price: Period,
	entitlements: Access,
}).with({
	access: { read: allow.public, delete: allow.public },
	hooks: {
		afterUpdate: () => {
			updated.subscriptions += 1
		},
	},
})
export const Purchases = definePurchase({
	name: 'Purchase',
	payer: () => User,
	product: Pack,
	fields: (f) => ({ note: f.string({ optional: true }) }),
}).with({
	access: { read: allow.public, delete: allow.public },
	hooks: {
		afterUpdate: () => {
			updated.purchases += 1
		},
	},
})
export const Balance = defineBalance({ name: 'Balance', owner: () => User })
export const CreditHistory = defineCreditHistory({
	name: 'CreditHistory',
	owner: () => User,
})

export const gems = defineCredit({ key: 'gems' })
export const pro = defineProduct({
	key: 'pro',
	prices: {
		monthly: { ids: ['pro_month', 'pro_month_v2'], gives: [gems(100)] },
		yearly: { ids: ['pro_year'] },
	},
})
export const gemPack = defineProduct({
	key: 'gemPack',
	ids: ['gems_500'],
	gives: [gems(500)],
})

/** The fake project's products: record id `prod_<store id>`. */
export const storeIds = [
	'pro_month',
	'pro_month_v2',
	'pro_year',
	'gems_500',
	'gems_old',
] as const

/** What the application logged, a line each. */
export type Line = {
	readonly level: 'info' | 'warn' | 'error'
	readonly message: string
	readonly details: object
}

export function loggerOf(lines: Line[]): Logger {
	const at =
		(level: Line['level']) =>
		(first: object | string, message?: string): void => {
			lines.push(
				typeof first === 'string'
					? { level, message: first, details: {} }
					: { level, message: message ?? '', details: first },
			)
		}
	const logger: Logger = {
		info: at('info'),
		warn: at('warn'),
		error: at('error'),
		child: () => logger,
	}
	return logger
}

/** A fake project holding the catalog's products and `premium`. */
export function fakeProject(): FakeRevenueCat {
	const fake = fakeRevenueCat()
	for (const id of storeIds) {
		fake.products.push({
			id: `prod_${id}`,
			store_identifier: id,
			type: id.startsWith('gems') ? 'consumable' : 'subscription',
			state: 'active',
		})
	}
	fake.entitlements.push({ id: 'entl_premium', lookup_key: 'premium' })
	return fake
}

/** The application, its fake project and its log; `served` adds GraphQL and REST. */
export function revenueCatApp(
	options: Partial<RevenueCatOptions> = {},
	models: Parameters<typeof defineApp>[0]['models'] = [
		Subscriptions,
		Purchases,
		Balance,
		CreditHistory,
	],
	served = false,
): {
	readonly app: object
	readonly fake: FakeRevenueCat
	readonly lines: Line[]
} {
	const fake = fakeProject()
	const lines: Line[] = []
	const app = defineApp({
		database: memory(),
		models: [User, ...models],
		plugins: [
			httpPlugin(),
			jobsPlugin({ jobs: [] }),
			...(served ? [graphqlPlugin(), restPlugin()] : []),
			revenueCatPlugin({
				projectId: fake.projectId,
				keys: { secret: fake.secret, webhook: fake.webhookSecret },
				products: [pro, gemPack],
				...options,
			}),
		],
		logger: loggerOf(lines),
	})
	return { app, fake, lines }
}

const day = 24 * 60 * 60 * 1000

/** A subscription of `customer` to `product`, a month long, renewing. */
export function subscription(
	customer: string,
	product: string,
	change: Partial<Subscription> = {},
): Subscription {
	const now = Date.now()
	return {
		id: `sub_${customer}_${product}`,
		customer_id: customer,
		product_id: `prod_${product}`,
		starts_at: now - day,
		current_period_ends_at: now + 29 * day,
		ends_at: null,
		gives_access: true,
		auto_renewal_status: 'will_renew',
		status: 'active',
		entitlements: ['premium'],
		environment: 'production',
		store: 'app_store',
		store_subscription_identifier: `tx_${customer}_${product}`,
		next_product_id: null,
		management_url: 'https://apps.apple.com/account/subscriptions',
		...change,
	}
}

/** A purchase of `product` by `customer`, paid once. */
export function purchase(
	customer: string,
	product: string,
	change: Partial<Purchase> = {},
): Purchase {
	return {
		id: `pur_${customer}_${product}`,
		customer_id: customer,
		product_id: `prod_${product}`,
		purchased_at: Date.now() - 60_000,
		quantity: 1,
		status: 'owned',
		environment: 'production',
		store: 'app_store',
		store_purchase_identifier: `tx_${customer}_${product}`,
		...change,
	}
}

let events = 0

/** An event of `customer`, as the API lists it. */
export function event(
	customer: string,
	type: string,
	body: CustomerEvent['body'] = {},
): CustomerEvent {
	events += 1
	return {
		id: `evt_${String(events)}`,
		type,
		body: {
			app_user_id: customer,
			environment: 'PRODUCTION',
			store: 'APP_STORE',
			...body,
		},
	}
}

/** Posts the customer's newest event to the application's webhook. */
export async function deliver(
	fake: FakeRevenueCat,
	url: string,
	one: CustomerEvent,
): Promise<Response> {
	const payload = JSON.stringify({
		api_version: '1.0',
		event: { ...one.body, id: one.id, type: one.type },
	})
	return postEvent(url, payload, { secret: fake.webhookSecret })
}

/**
 * The application's test, which checks after each test that every balance
 * is the sum of its history (D-462): the audit logs no gap.
 */
export function revenueCatTest(app: object, lines: Line[]): TestApplication {
	let gaps: readonly Line[] = []
	afterEach(() => {
		expect(gaps, 'Each balance is the sum of its history.').toStrictEqual([])
	})
	const test = testApplication(app)
	afterEach(async () => {
		const audited: Line[] = []
		await auditBalances(
			{
				balance: { queries: Balance },
				history: { queries: CreditHistory },
				owner: { queries: User },
			},
			loggerOf(audited),
		)
		gaps = audited
		lines.length = 0
	})
	return test
}
