// A payer's sync (D-460, D-465): an event says whom to read, the job reads
// RevenueCat back and writes the rows; a payment gives its credits once.
import { runJobs } from '@ultimabase/testing'
import { describe, expect, it } from 'vitest'
import { revenueCat } from './calls.ts'
import { RevenueCatCustomer, RevenueCatEvent } from './models.ts'
import {
	Balance,
	CreditHistory,
	deliver,
	event,
	M,
	purchase,
	Purchases,
	revenueCatApp,
	revenueCatTest,
	subscription,
	Subscriptions,
	User,
} from './test/app.ts'

const { app, fake, lines } = revenueCatApp()
const test = revenueCatTest(app, lines)

const user = async (email = 'ada@example.com') =>
	User.create({ data: { email } }, M)
const gemsOf = async (owner: { readonly id: string }) => {
	const where = { owner: { is: { id: owner.id } }, credit: 'gems' }
	return (await Balance.findFirst({ where }, M))?.amount ?? 0
}
const moves = async () =>
	(await CreditHistory.findMany({ orderBy: { createdAt: 'asc' } }, M)).map(
		({ change, reason }) => `${reason} ${String(change)}`,
	)
/** Records the event at the fake and posts it, then runs the jobs. */
const happened = async (
	customer: string,
	type: string,
	body: Parameters<typeof event>[2] = {},
) => {
	const one = event(customer, type, body)
	fake.customer(customer).events.push(one)
	const answer = await deliver(fake, test.url, one)
	expect(answer.status).toBe(200)
	await runJobs()
	return one
}

describe('a subscription', () => {
	it('is written from what RevenueCat holds, with its first payment', async () => {
		const ada = await user()
		fake.customer(ada.id).subscriptions.push(subscription(ada.id, 'pro_month'))
		await happened(ada.id, 'INITIAL_PURCHASE', {
			product_id: 'pro_month',
			transaction_id: `tx_${ada.id}_pro_month`,
			price: 10.79,
			price_in_purchased_currency: 9.99,
			currency: 'EUR',
			period_type: 'NORMAL',
		})
		const [row] = await Subscriptions.findMany({}, M)
		expect(row).toMatchObject({
			revenueCatId: `sub_${ada.id}_pro_month`,
			product: 'pro',
			price: 'monthly',
			storeProduct: 'pro_month',
			store: 'app_store',
			environment: 'production',
			status: 'active',
			givesAccess: true,
			entitlements: ['premium'],
			willRenew: true,
			cancelAt: null,
			amount: 9_99,
			currency: 'EUR',
		})
		expect(await gemsOf(ada)).toBe(100)
		// The same event again, and a sync, give nothing more.
		await revenueCat.sync(ada)
		expect(await moves()).toStrictEqual(['subscription 100'])
	})

	it('gives a renewal its credits, and nothing for a trial', async () => {
		const ada = await user()
		const held = fake.customer(ada.id)
		held.subscriptions.push(subscription(ada.id, 'pro_month'))
		const paid = { product_id: 'pro_month', price: 9.99, currency: 'EUR' }
		await happened(ada.id, 'INITIAL_PURCHASE', {
			...paid,
			transaction_id: 'tx_trial',
			period_type: 'TRIAL',
			price: 0,
		})
		await happened(ada.id, 'RENEWAL', {
			...paid,
			transaction_id: 'tx_1',
			price_in_purchased_currency: 9.99,
		})
		await happened(ada.id, 'RENEWAL', {
			...paid,
			transaction_id: 'tx_2',
			price_in_purchased_currency: 9.99,
		})
		expect(await moves()).toStrictEqual([
			'subscription 100',
			'subscription 100',
		])
		// Support's refund takes the second period's back.
		await happened(ada.id, 'CANCELLATION', {
			...paid,
			transaction_id: 'tx_2',
			price: -9.99,
			cancel_reason: 'CUSTOMER_SUPPORT',
		})
		expect(await gemsOf(ada)).toBe(100)
	})

	it('records a cancellation at the period end, and its end', async () => {
		const ada = await user()
		const ends = Date.now() + 10 * 24 * 60 * 60 * 1000
		fake.customer(ada.id).subscriptions.push(
			subscription(ada.id, 'pro_year', {
				auto_renewal_status: 'will_not_renew',
				current_period_ends_at: ends,
				ends_at: ends,
			}),
		)
		await happened(ada.id, 'CANCELLATION', { product_id: 'pro_year' })
		const [row] = await Subscriptions.findMany({}, M)
		expect(row).toMatchObject({
			price: 'yearly',
			willRenew: false,
			cancelAt: new Date(ends),
		})
		// RevenueCat no longer lists it: it ended.
		fake.customer(ada.id).subscriptions.length = 0
		await happened(ada.id, 'EXPIRATION', { product_id: 'pro_year' })
		expect(await Subscriptions.findMany({}, M)).toMatchObject([
			{ status: 'expired', givesAccess: false },
		])
	})

	it('names a product the catalog lacks in the log, and keeps its row', async () => {
		const ada = await user()
		fake.customer(ada.id).subscriptions.push(subscription(ada.id, 'gems_old'))
		await happened(ada.id, 'INITIAL_PURCHASE')
		expect(await Subscriptions.findMany({}, M)).toMatchObject([
			{ product: null, price: null, storeProduct: 'gems_old' },
		])
		expect(lines).toContainEqual({
			level: 'error',
			message: 'A RevenueCat product is not in the catalog.',
			details: { product: 'gems_old', payer: ada.id },
		})
	})

	it('records the product it changes into at the period end', async () => {
		const ada = await user()
		fake.customer(ada.id).subscriptions.push(
			subscription(ada.id, 'pro_month', {
				auto_renewal_status: 'will_change_product',
				next_product_id: 'prod_pro_year',
			}),
		)
		await happened(ada.id, 'PRODUCT_CHANGE')
		expect(await Subscriptions.findMany({}, M)).toMatchObject([
			{ willRenew: true, scheduledProduct: 'pro', scheduledPrice: 'yearly' },
		])
	})
})

describe('a gem pack', () => {
	it('records its payment and gives its gems once', async () => {
		const ada = await user()
		const held = fake.customer(ada.id)
		held.purchases.push(purchase(ada.id, 'gems_500', { quantity: 2 }))
		await happened(ada.id, 'NON_RENEWING_PURCHASE', {
			product_id: 'gems_500',
			transaction_id: `tx_${ada.id}_gems_500`,
			price: 9.8,
			price_in_purchased_currency: 7.98,
			currency: 'GBP',
		})
		expect(await Purchases.findMany({}, M)).toMatchObject([
			{
				product: 'gemPack',
				storeProduct: 'gems_500',
				quantity: 2,
				amount: 7_98,
				currency: 'GBP',
				refunded: 0,
				status: 'paid',
				note: null,
			},
		])
		expect(await gemsOf(ada)).toBe(1_000)
		await revenueCat.sync(ada)
		expect(await moves()).toStrictEqual(['purchase 1000'])
		// Refunded: its gems go back, and the row says so.
		held.purchases[0] = purchase(ada.id, 'gems_500', {
			quantity: 2,
			status: 'refunded',
		})
		await happened(ada.id, 'CANCELLATION')
		expect(await gemsOf(ada)).toBe(0)
		expect(await Purchases.findMany({}, M)).toMatchObject([
			{ refunded: 7_98, status: 'refunded' },
		])
	})
})

describe('the webhook', () => {
	it('stores an event once, and refuses a wrong signature', async () => {
		const ada = await user()
		const one = event(ada.id, 'TEST')
		await deliver(fake, test.url, one)
		await deliver(fake, test.url, one)
		expect(await RevenueCatEvent.count({}, M)).toBe(1)
		const forged = await fetch(`${test.url}/webhooks/revenuecat`, {
			method: 'POST',
			headers: { 'x-revenuecat-webhook-signature': 't=1,v1=00' },
			body: '{}',
		})
		expect(forged.status).toBe(401)
	})

	it('reads no customer for a payer the application lacks', async () => {
		await happened('stranger', 'INITIAL_PURCHASE')
		expect(await RevenueCatCustomer.count({}, M)).toBe(0)
		expect(await RevenueCatEvent.findMany({}, M)).toMatchObject([
			{ processedAt: expect.any(Date) },
		])
	})
})
