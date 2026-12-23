// A payer's sync (D-460, D-465): an event says whom to read, the job reads
// RevenueCat back and writes the rows; a payment gives its credits once.
import { runJobs } from '@ultimabase/testing'
import { describe, expect, it, vi } from 'vitest'
import { revenueCat } from './calls.ts'
import { RevenueCatCustomer, RevenueCatEvent } from './models.ts'
import { clientOf } from './running.ts'
import { postEvent, signature } from './testing.ts'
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
	updated,
	User,
} from './test/app.ts'

const { app, fake, lines } = revenueCatApp()
const processedAt: unknown = expect.any(Date)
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
/** When the payer synced is to be read again. */
const next = async () =>
	(await RevenueCatCustomer.findFirst({}, M))?.renewsAt?.getTime() ?? 0
/** Records the event at the fake and posts it, then runs the jobs. */
const day = 24 * 60 * 60 * 1000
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

	it("leaves an ended subscription out of a later one's payment", async () => {
		const ada = await user()
		const ended = Date.now() - 10 * day
		fake.customer(ada.id).subscriptions.push(
			subscription(ada.id, 'pro_month', {
				id: 'sub_old',
				starts_at: ended - 30 * day,
				current_period_ends_at: ended,
				ends_at: ended,
				gives_access: false,
				status: 'expired',
				auto_renewal_status: 'will_not_renew',
				store_subscription_identifier: 'tx_old',
			}),
			subscription(ada.id, 'pro_month', {
				id: 'sub_new',
				store_subscription_identifier: 'tx_new_order',
			}),
		)
		await happened(ada.id, 'INITIAL_PURCHASE', {
			product_id: 'pro_month',
			transaction_id: 'tx_new',
			purchased_at_ms: Date.now(),
			price_in_purchased_currency: 9.99,
			currency: 'EUR',
			period_type: 'NORMAL',
		})
		const rows = await Subscriptions.findMany(
			{ orderBy: { revenueCatId: 'asc' } },
			M,
		)
		expect(rows).toMatchObject([
			{ revenueCatId: 'sub_new', amount: 9_99, currency: 'EUR' },
			{ revenueCatId: 'sub_old', amount: null, currency: null },
		])
	})

	it('gives a renewal its credits, and nothing for a trial or a change', async () => {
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
		// A change only informs: the payment comes as its own event, and the
		// change's product is the one left.
		await happened(ada.id, 'PRODUCT_CHANGE', {
			...paid,
			transaction_id: 'tx_change',
			price_in_purchased_currency: 9.99,
		})
		// RevenueCat could not convert these to USD.
		const unconverted = { ...paid, price: null }
		await happened(ada.id, 'RENEWAL', {
			...unconverted,
			transaction_id: 'tx_3',
			price_in_purchased_currency: 9.99,
		})
		await happened(ada.id, 'RENEWAL', {
			...unconverted,
			transaction_id: 'tx_4',
			price_in_purchased_currency: null,
		})
		await happened(ada.id, 'INITIAL_PURCHASE', {
			...unconverted,
			transaction_id: 'tx_trial_2',
			period_type: 'TRIAL',
		})
		expect(await moves()).toStrictEqual([
			'subscription 100',
			'subscription 100',
			'subscription 100',
			'subscription 100',
		])
		// Support's cancellation at no cost takes nothing back.
		await happened(ada.id, 'CANCELLATION', {
			...paid,
			transaction_id: 'tx_1',
			price: 0,
			cancel_reason: 'CUSTOMER_SUPPORT',
		})
		expect(await gemsOf(ada)).toBe(400)
		await happened(ada.id, 'CANCELLATION', {
			...unconverted,
			transaction_id: 'tx_3',
			price_in_purchased_currency: -9.99,
			cancel_reason: 'CUSTOMER_SUPPORT',
		})
		expect(await gemsOf(ada)).toBe(300)
		// Support's refund takes the second period's back.
		await happened(ada.id, 'CANCELLATION', {
			...paid,
			transaction_id: 'tx_2',
			price: -9.99,
			cancel_reason: 'CUSTOMER_SUPPORT',
		})
		expect(await gemsOf(ada)).toBe(200)
		// The App Store reverses that refund: its gems come back (D-466).
		await happened(ada.id, 'REFUND_REVERSED', {
			...paid,
			transaction_id: 'tx_2',
		})
		expect(await gemsOf(ada)).toBe(300)
		expect((await moves()).slice(-2)).toStrictEqual([
			'refund -100',
			'restored 100',
		])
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
		const [expired] = await Subscriptions.findMany({}, M)
		expect(expired).toMatchObject({ status: 'expired', givesAccess: false })
		// Already expired: a later sync leaves the row alone.
		await new Promise((resolve) => setTimeout(resolve, 5))
		await revenueCat.sync(ada)
		expect(await Subscriptions.findMany({}, M)).toStrictEqual([expired])
	})

	it('keeps what a later sync wrote when an older one writes last', async () => {
		const ada = await user()
		const held = fake.customer(ada.id).subscriptions
		held.push(subscription(ada.id, 'pro_month'))
		await revenueCat.sync(ada)
		// The older sync reads the live subscription, then waits.
		const client = clientOf('test')
		const read = client.subscriptions.bind(client)
		const hasRead = Promise.withResolvers<void>()
		const release = Promise.withResolvers<void>()
		vi.spyOn(client, 'subscriptions').mockImplementationOnce(async (id) => {
			const answer = await read(id)
			hasRead.resolve()
			await release.promise
			return answer
		})
		const older = revenueCat.sync(ada)
		await hasRead.promise
		// Refunded meanwhile: the later sync reads and writes it first.
		held[0] = subscription(ada.id, 'pro_month', {
			status: 'expired',
			gives_access: false,
		})
		await revenueCat.sync(ada)
		release.resolve()
		await older
		expect(await Subscriptions.findMany({}, M)).toMatchObject([
			{ status: 'expired', givesAccess: false },
		])
		// Nothing gives access: the hourly scan has no period to wait for.
		expect(await RevenueCatCustomer.findMany({}, M)).toMatchObject([
			{ renewsAt: null },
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
		await happened(ada.id, 'CANCELLATION', {
			product_id: 'gems_500',
			transaction_id: `tx_${ada.id}_gems_500`,
			price: -9.8,
			price_in_purchased_currency: -7.98,
			currency: 'GBP',
			cancel_reason: 'CUSTOMER_SUPPORT',
		})
		expect(await gemsOf(ada)).toBe(0)
		// The refund's negative price leaves the amount paid.
		expect(await Purchases.findMany({}, M)).toMatchObject([
			{ amount: 7_98, refunded: 7_98, status: 'refunded' },
		])
		// The store reverses the refund: owned again, its gems come back.
		held.purchases[0] = purchase(ada.id, 'gems_500', { quantity: 2 })
		await revenueCat.sync(ada)
		await revenueCat.sync(ada)
		expect(await gemsOf(ada)).toBe(1_000)
		expect(await moves()).toStrictEqual([
			'purchase 1000',
			'refund -1000',
			'restored 1000',
		])
		expect(await Purchases.findMany({}, M)).toMatchObject([
			{ amount: 7_98, refunded: 0, status: 'paid' },
		])
	})
	it('leaves a purchase whose status it does not know as it was', async () => {
		const ada = await user()
		const pack = purchase(ada.id, 'gems_500', { status: 'unknown' })
		fake.customer(ada.id).purchases.push(pack)
		await revenueCat.sync(ada)
		expect(await gemsOf(ada)).toBe(0)
		expect(await Purchases.findMany({}, M)).toStrictEqual([])
		expect(lines).toStrictEqual([
			{
				level: 'warn',
				message:
					'A RevenueCat purchase has a status the plugin does not know: it is left as it was.',
				details: { purchase: pack.id },
			},
		])
	})
})

describe('what a sync reads', () => {
	it('writes a lifetime grant, and logs an entitlement the enum lacks', async () => {
		const ada = await user()
		fake.customer(ada.id).subscriptions.push(
			subscription(ada.id, 'grant', {
				product_id: null,
				store: 'promotional',
				current_period_ends_at: null,
				auto_renewal_status: 'will_not_renew',
				entitlements: ['premium', 'vip'],
			}),
		)
		await revenueCat.sync(ada)
		expect(await Subscriptions.findMany({}, M)).toMatchObject([
			{
				product: null,
				price: null,
				storeProduct: null,
				currentPeriodEnd: null,
				cancelAt: null,
				entitlements: ['premium'],
			},
		])
		expect(lines).toStrictEqual([
			{
				level: 'error',
				message:
					"A RevenueCat subscription gives entitlements Subscription's enum misses.",
				details: { subscription: `sub_${ada.id}_grant`, entitlements: ['vip'] },
			},
		])
		expect(
			(await RevenueCatCustomer.findFirstOrThrow({}, M)).renewsAt,
		).toBeNull()
	})

	it('reads the products once for the ids it does not know, and again later', async () => {
		const ada = await user()
		const added = (ids: readonly string[]) => {
			for (const id of ids) {
				fake.products.push({
					id: `prod_${id}`,
					store_identifier: id,
					type: 'subscription',
					state: 'active',
				})
				fake.customer(ada.id).subscriptions.push(subscription(ada.id, id))
			}
		}
		const before = fake.calls.length
		const reads = () =>
			fake.calls.slice(before).filter((call) => call.path === '/products')
		added(['new_a', 'new_b'])
		await revenueCat.sync(ada)
		expect(reads()).toHaveLength(1)
		added(['new_c'])
		await revenueCat.sync(ada)
		fake.products.splice(-3)
		expect(reads()).toHaveLength(2)
		expect(
			await Subscriptions.findMany({ orderBy: { storeProduct: 'asc' } }, M),
		).toMatchObject([
			{ storeProduct: 'new_a' },
			{ storeProduct: 'new_b' },
			{ storeProduct: 'new_c' },
		])
	})

	it('writes nothing when a sync finds its rows unchanged', async () => {
		const ada = await user()
		fake.customer(ada.id).subscriptions.push(subscription(ada.id, 'pro_year'))
		fake.customer(ada.id).purchases.push(purchase(ada.id, 'gems_500'))
		await revenueCat.sync(ada)
		updated.subscriptions = 0
		updated.purchases = 0
		await revenueCat.sync(ada)
		expect(updated).toStrictEqual({ subscriptions: 0, purchases: 0 })
		fake.customer(ada.id).subscriptions[0] = subscription(ada.id, 'pro_year', {
			auto_renewal_status: 'will_not_renew',
		})
		await revenueCat.sync(ada)
		expect(updated).toStrictEqual({ subscriptions: 1, purchases: 0 })
	})

	it('moves a subscription to the payer it was transferred to', async () => {
		const ada = await user()
		const bob = await user('bob@example.com')
		const held = subscription(ada.id, 'pro_year')
		fake.customer(ada.id).subscriptions.push(held)
		await revenueCat.sync(ada)
		fake.customer(ada.id).subscriptions.pop()
		fake.customer(bob.id).subscriptions.push({ ...held, customer_id: bob.id })
		await revenueCat.sync(bob)
		const where = { payer: { is: { id: bob.id } } }
		expect(await Subscriptions.count({ where }, M)).toBe(1)
		expect(await Subscriptions.count({}, M)).toBe(1)
	})

	it('leaves it to that payer when an older sync of the first writes last', async () => {
		const ada = await user()
		const bob = await user('bob@example.com')
		const held = subscription(ada.id, 'pro_year')
		fake.customer(ada.id).subscriptions.push(held)
		await revenueCat.sync(ada)
		const client = clientOf('test')
		const read = client.subscriptions.bind(client)
		const hasRead = Promise.withResolvers<void>()
		const release = Promise.withResolvers<void>()
		vi.spyOn(client, 'subscriptions').mockImplementationOnce(async (id) => {
			const answer = await read(id)
			hasRead.resolve()
			await release.promise
			return answer
		})
		const older = revenueCat.sync(ada)
		await hasRead.promise
		// Bob's sync begins to read a later millisecond.
		await new Promise((resolve) => setTimeout(resolve, 5))
		fake.customer(ada.id).subscriptions.pop()
		fake.customer(bob.id).subscriptions.push({ ...held, customer_id: bob.id })
		await revenueCat.sync(bob)
		release.resolve()
		await older
		const where = { payer: { is: { id: bob.id } } }
		expect(await Subscriptions.findMany({ where }, M)).toMatchObject([
			{ givesAccess: true, status: 'active' },
		])
		expect(await Subscriptions.count({}, M)).toBe(1)
	})

	it.each([
		['EXPIRATION', {}],
		['CANCELLATION', { cancel_reason: 'UNSUBSCRIBE' }],
		['BILLING_ISSUE', {}],
		['UNCANCELLATION', {}],
		['SUBSCRIPTION_EXTENDED', {}],
		['REFUND_REVERSED', {}],
	])('keeps the amount paid after %s, whose price is 0', async (type, body) => {
		const ada = await user()
		fake.customer(ada.id).subscriptions.push(subscription(ada.id, 'pro_month'))
		const paid = {
			product_id: 'pro_month',
			transaction_id: `tx_${ada.id}_pro_month`,
			currency: 'EUR',
		}
		await happened(ada.id, 'INITIAL_PURCHASE', {
			...paid,
			price_in_purchased_currency: 9.99,
		})
		await happened(ada.id, type, {
			...paid,
			price_in_purchased_currency: 0,
			...body,
		})
		expect(await Subscriptions.findMany({}, M)).toMatchObject([
			{ amount: 999, currency: 'EUR' },
		])
	})

	it('writes one row for a purchase RevenueCat lists twice', async () => {
		const ada = await user()
		const bought = purchase(ada.id, 'gems_500')
		fake.customer(ada.id).purchases.push(bought, bought)
		const held = subscription(ada.id, 'pro_year')
		fake.customer(ada.id).subscriptions.push(held, held)
		await revenueCat.sync(ada)
		expect(await Purchases.count({}, M)).toBe(1)
		expect(await Subscriptions.count({}, M)).toBe(1)
		expect(await gemsOf(ada)).toBe(500)
	})

	it('reads the rows and the ledger once for any number of purchases', async () => {
		const ada = await user()
		const { purchases } = fake.customer(ada.id)
		const buy = (n: number) =>
			purchases.push(
				purchase(ada.id, 'gems_500', {
					id: `bought_${String(n)}`,
					store_purchase_identifier: `tx_${String(n)}`,
				}),
			)
		buy(0)
		await revenueCat.sync(ada)
		const one = await test.queries(async () => revenueCat.sync(ada))
		for (let n = 1; n < 20; n++) buy(n)
		await revenueCat.sync(ada)
		expect(await gemsOf(ada)).toBe(10_000)
		const twenty = await test.queries(async () => revenueCat.sync(ada))
		expect(twenty).toStrictEqual(one)
	})

	it('gives a payment one sync reads twice its credits once', async () => {
		const ada = await user()
		fake.customer(ada.id).subscriptions.push(subscription(ada.id, 'pro_month'))
		const paid = {
			product_id: 'pro_month',
			transaction_id: 'tx_twice',
			price: 9.99,
			currency: 'EUR',
		}
		fake
			.customer(ada.id)
			.events.push(
				event(ada.id, 'INITIAL_PURCHASE', paid),
				event(ada.id, 'RENEWAL', paid),
			)
		await revenueCat.sync(ada)
		expect(await moves()).toStrictEqual(['subscription 100'])
	})

	it("records a purchase of a subscription's store id without a product", async () => {
		const ada = await user()
		fake.customer(ada.id).purchases.push(purchase(ada.id, 'pro_month'))
		await revenueCat.sync(ada)
		expect(await Purchases.findMany({}, M)).toMatchObject([{ product: null }])
		expect(await moves()).toStrictEqual([])
	})

	it('reads a payer again at the end set, or a day after a past one', async () => {
		const ada = await user()
		const { subscriptions } = fake.customer(ada.id)
		const ends = Date.now() + 5 * 60 * 60 * 1000
		subscriptions[0] = subscription(ada.id, 'pro_month', { ends_at: ends })
		await revenueCat.sync(ada)
		expect(await next()).toBe(ends)
		const past = Date.now() - 1000
		subscriptions[0] = subscription(ada.id, 'pro_month', {
			current_period_ends_at: past,
		})
		await revenueCat.sync(ada)
		expect(await next()).toBeGreaterThan(Date.now() + day - 60_000)
	})

	it('gives nothing for a price without credits, or a product it does not sell', async () => {
		const ada = await user()
		fake.customer(ada.id).subscriptions.push(subscription(ada.id, 'pro_year'))
		const paid = { price: 99.99, currency: 'EUR' }
		for (const product of ['pro_year', 'gems_old', 'gems_500']) {
			await happened(ada.id, 'RENEWAL', {
				...paid,
				product_id: product,
				transaction_id: `tx_${product}`,
			})
		}
		expect(await moves()).toStrictEqual([])
	})

	it('records a pack whose payment it has no event of, its amount unknown', async () => {
		const ada = await user()
		fake.customer(ada.id).purchases.push(purchase(ada.id, 'gems_500'))
		await revenueCat.sync(ada)
		expect(await Purchases.findMany({}, M)).toMatchObject([
			{ product: 'gemPack', amount: null, refunded: null, status: 'paid' },
		])
		expect(await gemsOf(ada)).toBe(500)
	})

	it('writes once when two syncs of a new payer run at once', async () => {
		const ada = await user()
		fake.customer(ada.id).purchases.push(purchase(ada.id, 'gems_500'))
		await Promise.all([revenueCat.sync(ada), revenueCat.sync(ada)])
		expect(await RevenueCatCustomer.count({}, M)).toBe(1)
		expect(await Purchases.count({}, M)).toBe(1)
		expect(await moves()).toStrictEqual(['purchase 500'])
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

	it('names the payers a redemption names, anonymous ones left out', async () => {
		const bob = await user('bob@example.com')
		const redeemed = {
			id: 'evt_redeemed',
			type: 'PURCHASE_REDEEMED',
			redeemed_from: ['$RCAnonymousID:web'],
			redeemed_by: [bob.id],
		}
		const payload = JSON.stringify({ api_version: '1.0', event: redeemed })
		const secret = fake.webhookSecret
		expect((await postEvent(test.url, payload, { secret })).status).toBe(200)
		const [row] = await RevenueCatEvent.findMany({}, M)
		expect(row?.customers).toBe(JSON.stringify([bob.id]))
	})

	it.each(['aliases', 'redeemed_from'])(
		'syncs a payer %s names',
		async (key) => {
			const ada = await user()
			fake.customer(ada.id).purchases.push(purchase(ada.id, 'gems_500'))
			await deliver(
				fake,
				test.url,
				event('$RCAnonymousID:x', 'RENEWAL', { [key]: [ada.id] }),
			)
			await runJobs()
			expect(await Purchases.count({}, M)).toBe(1)
		},
	)

	it.each([
		['older than five minutes, as a replay', -6],
		['made more than five minutes ahead', 6],
	])('refuses a signature %s', async (_, minutes) => {
		const payload = JSON.stringify({ event: { id: 'evt_old', type: 'TEST' } })
		const old = Date.now() + minutes * 60 * 1000
		const replayed = await fetch(`${test.url}/webhooks/revenuecat`, {
			method: 'POST',
			headers: {
				'x-revenuecat-webhook-signature': signature(
					payload,
					fake.webhookSecret,
					old,
				),
			},
			body: payload,
		})
		expect(replayed.status).toBe(401)
		expect(await RevenueCatEvent.count({}, M)).toBe(0)
	})

	it('refuses a signed body that is not an event, storing nothing', async () => {
		const answer = await postEvent(test.url, '{"event":{"id":""}}', {
			secret: fake.webhookSecret,
		})
		expect(answer.status).toBe(400)
		expect(await answer.json()).toStrictEqual({
			code: 'VALIDATION_FAILED',
			message: 'The body is not a RevenueCat event.',
		})
		const unread = await postEvent(test.url, 'not json', {
			secret: fake.webhookSecret,
		})
		expect(unread.status).toBe(400)
		expect(await RevenueCatEvent.count({}, M)).toBe(0)
	})

	it('reads no customer for a payer the application lacks', async () => {
		await happened('stranger', 'INITIAL_PURCHASE')
		expect(await RevenueCatCustomer.count({}, M)).toBe(0)
		expect(await RevenueCatEvent.findMany({}, M)).toMatchObject([
			{ processedAt },
		])
	})
})
