// The fake project's store (D-469): what an application's test does in a
// line reaches its rows and its credits as a real purchase would.
import { runJobs } from '@ultimabase/testing'
import { describe, expect, it } from 'vitest'
import {
	Balance,
	M,
	Purchases,
	revenueCatApp,
	revenueCatTest,
	Subscriptions,
	User,
} from './test/app.ts'

const { app, fake, lines } = revenueCatApp()
const day = 24 * 60 * 60 * 1000
const payer = async () => User.create({ data: { email: 'a@b.c' } }, M)

describe("the fake project's store", () => {
	const test = revenueCatTest(app, lines)
	/** What the application holds, once the events were delivered. */
	const held = async () => {
		await fake.deliver(test.url)
		await runJobs()
		const [subscription] = await Subscriptions.findMany({}, M)
		const [purchase] = await Purchases.findMany({}, M)
		const [balance] = await Balance.findMany({}, M)
		return { subscription, purchase, gems: balance?.amount ?? 0 }
	}

	it('subscribes, renews, cancels and expires', async () => {
		const ada = await payer()
		const sub = fake.buy(ada, 'pro_month', {
			amount: 8_49,
			currency: 'gbp',
			entitlements: ['premium'],
			store: 'play_store',
			environment: 'sandbox',
			until: new Date(Date.now() + 7 * day),
		})
		const first = await held()
		expect(first).toMatchObject({
			subscription: {
				revenueCatId: sub,
				product: 'pro',
				price: 'monthly',
				status: 'active',
				entitlements: ['premium'],
				store: 'play_store',
				environment: 'sandbox',
				amount: 8_49,
				currency: 'GBP',
			},
			gems: 100,
		})
		// Delivered once: nothing is given twice.
		expect((await held()).gems).toBe(100)

		fake.renew(sub)
		const second = await held()
		expect(second.gems).toBe(200)
		const ends = [first, second].map(
			(one) => one.subscription?.currentPeriodEnd?.getTime() ?? 0,
		)
		expect(Math.round(((ends[1] ?? 0) - (ends[0] ?? 0)) / day)).toBe(7)

		fake.cancel(sub)
		expect((await held()).subscription).toMatchObject({
			status: 'active',
			givesAccess: true,
			willRenew: false,
			cancelAt: second.subscription?.currentPeriodEnd,
		})
		fake.expire(sub)
		expect(await held()).toMatchObject({
			subscription: { status: 'expired', givesAccess: false },
			gems: 200,
		})
	})

	it('refunds the latest payment of a subscription, and its access', async () => {
		const sub = fake.buy(await payer(), 'pro_month')
		fake.renew(sub)
		expect(await held()).toMatchObject({
			subscription: { amount: 9_99, currency: 'USD' },
			gems: 200,
		})
		fake.refund(sub)
		expect(await held()).toMatchObject({
			subscription: { status: 'expired', givesAccess: false },
			gems: 100,
		})
	})

	it("gives a trial's credits with its first payment", async () => {
		const sub = fake.buy(await payer(), 'pro_month', { trial: true })
		expect(await held()).toMatchObject({
			subscription: { status: 'trialing', amount: 0 },
			gems: 0,
		})
		expect(() => {
			fake.refund(sub)
		}).toThrow('is in its trial: it paid nothing.')
		fake.renew(sub)
		expect(await held()).toMatchObject({
			subscription: { status: 'active', amount: 9_99 },
			gems: 100,
		})
		fake.refund(sub)
		expect((await held()).gems).toBe(0)
	})

	it('renews into the product a change scheduled', async () => {
		const ada = await payer()
		const sub = fake.buy(ada, 'pro_month')
		const { subscriptions } = fake.customer(ada.id)
		const [one] = subscriptions
		if (one === undefined) throw new Error('no subscription')
		subscriptions[0] = { ...one, next_product_id: 'prod_pro_year' }
		fake.renew(sub)
		expect((await held()).subscription).toMatchObject({
			price: 'yearly',
			scheduledPrice: null,
			amount: 9_99,
		})
	})

	it('buys packs, in a currency without decimals, and refunds them', async () => {
		const pack = fake.buy(await payer(), 'gems_500', {
			amount: 1_500,
			currency: 'JPY',
			quantity: 2,
		})
		expect(await held()).toMatchObject({
			purchase: {
				revenueCatId: pack,
				product: 'gemPack',
				quantity: 2,
				amount: 1_500,
				currency: 'JPY',
				status: 'paid',
			},
			gems: 1_000,
		})
		fake.refund(pack)
		expect(await held()).toMatchObject({
			purchase: { status: 'refunded', refunded: 1_500 },
			gems: 0,
		})
	})

	it('refuses what the project does not hold', async () => {
		const ada = await payer()
		expect(() => fake.buy(ada, 'pro_moth')).toThrow('has no product pro_moth')
		expect(() =>
			fake.buy(ada, 'pro_month', { entitlements: ['gold'] }),
		).toThrow('has no entitlement gold')
		expect(() => fake.buy(ada, 'pro_month', { currency: 'pounds' })).toThrow(
			'pounds is not a currency.',
		)
		expect(() => {
			fake.renew('sub_1')
		}).toThrow('sub_1 was not bought')
		const pack = fake.buy(ada, 'gems_500')
		expect(() => {
			fake.renew(pack)
		}).toThrow(`${pack} is not a subscription.`)
		await expect(fake.deliver(test.url, '/elsewhere')).rejects.toThrow(
			'The webhook answered 404 to NON_RENEWING_PURCHASE.',
		)
		// The refused event is posted again.
		expect((await held()).gems).toBe(500)
	})
})
