// The plugin against RevenueCat's sandbox (D-463), with `yarn
// test:revenuecat` and REVENUECAT_SECRET_KEY: what the fake cannot prove,
// that RevenueCat answers what the schemas expect and sends the events the
// plugin reads. Payers buy in Web Billing with Stripe's test cards, where a
// month lasts 5 minutes; each payer's events are posted, signed, to the
// application, and the payers' customers are deleted at the end. CI runs
// it each night and on every run of `main`, never on a pull request.
import { defineApp, defineEnum, defineModel, master, memory } from 'ultimabase'
import { defineCredit } from '@ultimabase/credits'
import { httpPlugin } from '@ultimabase/http'
import { jobsPlugin } from '@ultimabase/jobs'
import { testApplication } from '@ultimabase/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
	defineBalance,
	defineCreditHistory,
	definePurchase,
	defineSubscription,
} from './billing.ts'
import { revenueCat } from './calls.ts'
import { revenueCatPlugin } from './plugin.ts'
import { defineProduct } from './product.ts'
import { revenueCatSandbox } from './sandbox.ts'
import { buy, cards, closeBrowser } from './test/web-billing.ts'

const M = { as: master }
const secret = process.env['REVENUECAT_SECRET_KEY']
const webhook = 'the-sandbox-suite-webhook-secret'
const sandbox = revenueCatSandbox({
	projectId: 'projce0fc804',
	secret,
	webhook,
	purchaseLink: 'https://pay.rev.cat/sandbox/ntfddluftnabmmbi/',
})

const User = defineModel({
	name: 'User',
	fields: (f) => ({ email: f.string() }),
})
const Plan = defineEnum('Plan', ['pro', 'premium'])
const Period = defineEnum('Period', ['daily', 'monthly', 'yearly'])
const Access = defineEnum('Access', ['premium', 'pro'])
const Pack = defineEnum('Pack', ['gems100', 'gems500', 'lifetime'])
const Subscription = defineSubscription({
	name: 'Subscription',
	payer: () => User,
	product: Plan,
	price: Period,
	entitlements: Access,
})
const Purchase = definePurchase({
	name: 'Purchase',
	payer: () => User,
	product: Pack,
})
const Balance = defineBalance({ name: 'Balance', owner: () => User })
const CreditHistory = defineCreditHistory({
	name: 'CreditHistory',
	owner: () => User,
})

const gems = defineCredit({ key: 'gems' })
/** The sandbox's products: each store id it sells. */
const products = [
	defineProduct({
		key: 'pro',
		prices: {
			daily: { ids: ['pro_day'] },
			monthly: { ids: ['pro_month'] },
			yearly: { ids: ['pro_year'] },
		},
	}),
	defineProduct({
		key: 'premium',
		prices: { monthly: { ids: ['premium_month'], gives: [gems(50)] } },
	}),
	defineProduct({ key: 'gems100', ids: ['gems_100'], gives: [gems(100)] }),
	defineProduct({ key: 'gems500', ids: ['gems_500'], gives: [gems(500)] }),
	defineProduct({ key: 'lifetime', ids: ['lifetime'], gives: [] }),
]

const app = defineApp({
	database: memory(),
	models: [User, Subscription, Purchase, Balance, CreditHistory],
	plugins: [
		httpPlugin(),
		jobsPlugin({ jobs: [] }),
		revenueCatPlugin({
			projectId: 'projce0fc804',
			keys: secret === undefined ? undefined : { secret, webhook },
			products,
		}),
	],
})

const aDate: unknown = expect.any(Date)
const minute = 60_000
/** A purchase reaches RevenueCat's API within seconds. */
const soon = { timeout: 2 * minute, interval: 5_000 }
/** A sandbox month lasts 5 minutes; a renewal's events follow it. */
const month = { timeout: 8 * minute, interval: 15_000 }

type Payer = { readonly id: string }

const payer = async (name: string): Promise<Payer> =>
	User.create({ data: { email: `${name}@example.com` } }, M)

beforeAll(async () => {
	// The sandbox sells what the code declares, read as an application's tests would.
	await sandbox.expectCatalog(products)
})
afterAll(async () => {
	await closeBrowser()
	await sandbox.cleanup()
})

describe('a payer at RevenueCat', () => {
	const test = testApplication(app)

	/** The payer's rows, once the events RevenueCat holds were delivered. */
	const rows = async (one: Payer) => {
		await sandbox.deliver(test.url)
		const is = { is: { id: { equals: one.id } } }
		const [subscriptions, purchases, balances] = await Promise.all([
			Subscription.findMany({ where: { payer: is } }, M),
			Purchase.findMany({ where: { payer: is } }, M),
			Balance.findMany({ where: { owner: is } }, M),
		])
		return { subscriptions, purchases, balances }
	}

	/** Buys in Web Billing, until the payer's rows of `kind` match `expected`. */
	const bought = async (
		one: Payer,
		name: RegExp,
		card: string,
		kind: 'subscriptions' | 'purchases',
		expected: readonly object[],
	): Promise<void> => {
		await buy(sandbox.purchaseUrl(one), name, card, async () => {
			await expect
				.poll(async () => (await rows(one))[kind], soon)
				.toMatchObject(expected)
		})
	}

	it('is given an entitlement, then loses it (D-461 point 5)', async () => {
		const ada = await payer('ada')
		sandbox.customer(ada)
		await revenueCat.grantEntitlement({
			payer: ada,
			entitlement: 'pro',
			until: new Date(Date.now() + 24 * 60 * minute),
		})
		// A grant has no product: its row has none (D-465 point 9).
		expect((await rows(ada)).subscriptions).toMatchObject([
			{
				store: 'promotional',
				environment: 'production',
				product: null,
				storeProduct: null,
				entitlements: ['pro'],
				givesAccess: true,
				amount: 0,
			},
		])
		// One within two hours of the revoked grant's end RevenueCat ignores,
		// and the call says so (D-468 point 4).
		await expect(
			revenueCat.grantEntitlement({
				payer: ada,
				entitlement: 'pro',
				until: new Date(Date.now() + 60 * minute),
			}),
		).rejects.toThrow('RevenueCat ignored the grant of pro')
		// A shorter grant replaces it, which RevenueCat alone ignores (D-468).
		const sooner = new Date(Date.now() + 3 * 60 * minute)
		await revenueCat.grantEntitlement({
			payer: ada,
			entitlement: 'pro',
			until: sooner,
		})
		const ends = (await rows(ada)).subscriptions
			.filter((row) => row.givesAccess)
			.map((row) => row.currentPeriodEnd?.getTime())
		expect(ends).toHaveLength(1)
		expect(Math.abs((ends[0] ?? 0) - sooner.getTime())).toBeLessThan(minute)
		await revenueCat.revokeEntitlement({ payer: ada, entitlement: 'pro' })
		expect(
			(await rows(ada)).subscriptions.map(({ store, givesAccess }) => ({
				store,
				givesAccess,
			})),
		).not.toContainEqual({ store: 'promotional', givesAccess: true })
	})

	it('buys gems once, in Web Billing, and is given them once', async () => {
		const ada = await payer('ada')
		await bought(ada, /^100 gems/u, cards.pays, 'purchases', [
			{ product: 'gems100' },
		])
		// Delivered again, nothing is given twice.
		expect(await rows(ada)).toMatchObject({
			purchases: [
				{
					product: 'gems100',
					storeProduct: 'gems_100',
					store: 'rc_billing',
					environment: 'sandbox',
					quantity: 1,
					status: 'paid',
					amount: 99,
					currency: 'EUR',
				},
			],
			balances: [{ credit: 'gems', amount: 100 }],
		})
	})

	it(
		'renews, is canceled and expires; a trial ends on a declined card',
		async () => {
			const ada = await payer('ada')
			const bob = await payer('bob')
			await bought(ada, /MONTHLY\s*Premium/u, cards.pays, 'subscriptions', [
				{ status: 'active' },
			])
			await bought(
				bob,
				/Free for 1 week/u,
				cards.declinesLater,
				'subscriptions',
				[{ status: 'trialing' }],
			)
			const first = await rows(ada)
			expect(first).toMatchObject({
				subscriptions: [
					{
						product: 'premium',
						price: 'monthly',
						storeProduct: 'premium_month',
						store: 'rc_billing',
						environment: 'sandbox',
						// The sandbox project attaches premium_month to both.
						entitlements: ['premium', 'pro'],
						givesAccess: true,
						willRenew: true,
						cancelAt: null,
						amount: 999,
						currency: 'EUR',
					},
				],
				balances: [{ credit: 'gems', amount: 50 }],
			})
			expect((await rows(bob)).subscriptions).toMatchObject([
				{ product: 'pro', price: 'monthly', givesAccess: true },
			])
			// Web Billing's page, where the payer changes its card or cancels.
			await expect(revenueCat.portal({ payer: ada })).resolves.toMatch(
				/^https:\/\//u,
			)
			const firstEnd = first.subscriptions[0]?.currentPeriodEnd ?? new Date()
			// A renewal gives the period's credits again, once.
			await expect
				.poll(async () => (await rows(ada)).balances, month)
				.toMatchObject([{ credit: 'gems', amount: 100 }])
			// RevenueCat charges a renewal before the period ends, and its API moves
			// the period only then: the sync just after the end reads it (D-470).
			await expect
				.poll(
					async () =>
						(await rows(ada)).subscriptions[0]?.currentPeriodEnd?.getTime(),
					month,
				)
				.toBeGreaterThan(firstEnd.getTime())
			expect((await rows(ada)).balances).toMatchObject([
				{ credit: 'gems', amount: 100 },
			])
			await revenueCat.cancelAtPeriodEnd(ada)
			expect((await rows(ada)).subscriptions).toMatchObject([
				{
					status: 'active',
					willRenew: false,
					givesAccess: true,
					cancelAt: aDate,
				},
			])
			await expect
				.poll(async () => (await rows(ada)).subscriptions, month)
				.toMatchObject([{ status: 'expired', givesAccess: false }])
			// The trial's end charges the declined card: the payer is asked to pay.
			await expect
				.poll(async () => (await rows(bob)).subscriptions[0]?.status, month)
				.toMatch(/^(?:in_billing_retry|in_grace_period|expired)$/u)
			expect((await rows(bob)).balances).toStrictEqual([])
		},
		25 * minute,
	)
})
