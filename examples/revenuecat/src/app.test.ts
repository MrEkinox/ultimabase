// On a RevenueCat project in memory: a user subscribes in the App Store,
// paying in pounds, buys gems in the app and spends them; another pays on
// the web and has the server end the subscription; RevenueCat's signed
// events reach the application's webhook.
import type {
	CustomerEvent,
	Subscription as Held,
} from '@ultimabase/revenuecat/testing'
import {
	fakeRevenueCat,
	postEvent,
	signature,
} from '@ultimabase/revenuecat/testing'
import { asUser, runJobs, testApplication } from '@ultimabase/testing'
import { asMaster } from 'ultimabase'
import { expect, it, vi } from 'vitest'
import { Balance, Subscription, User } from './models.ts'
import {
	account,
	boost,
	endOne,
	endSubscriptions,
	giftPremium,
	managePage,
	shopPage,
	syncPurchases,
	takeBackPremium,
	welcome,
} from './shop.ts'

//#region keys
// The application's RevenueCat project, in memory: its secret reaches it,
// and no test reaches RevenueCat. The application reads the keys when
// `app.ts` loads.
const project = fakeRevenueCat()
vi.stubEnv('REVENUECAT_SECRET_KEY', project.secret)
vi.stubEnv('REVENUECAT_WEBHOOK_SECRET', project.webhookSecret)
const { app } = await import('./app.ts')
const test = testApplication(app)
//#endregion

//#region project
// What the project holds: the stores' products, and the entitlement they
// give, as its dashboard sets them up.
for (const id of ['pro_month', 'pro_month_v2', 'pro_year', 'gems_500']) {
	const type = id.startsWith('pro') ? 'subscription' : 'consumable'
	project.products.push({
		id: `prod_${id}`,
		store_identifier: id,
		type,
		state: 'active',
	})
}
project.entitlements.push({ id: 'entl_premium', lookup_key: 'premium' })
//#endregion
project.products.push({
	id: 'prod_lifetime',
	store_identifier: 'lifetime',
	type: 'non_consumable',
	state: 'active',
})

const day = 24 * 60 * 60 * 1000

const user = async (email: string) => User.create({ data: { email } }, asMaster)

/** A subscription RevenueCat holds for `payer`: a month, renewing. */
function held(payer: string, change: Partial<Held> = {}): Held {
	const now = Date.now()
	return {
		id: `sub_${payer}`,
		customer_id: payer,
		product_id: 'prod_pro_month_v2',
		starts_at: now - day,
		current_period_ends_at: now + 29 * day,
		ends_at: null,
		gives_access: true,
		auto_renewal_status: 'will_renew',
		status: 'active',
		entitlements: ['premium'],
		environment: 'production',
		store: 'app_store',
		store_subscription_identifier: `tx_${payer}`,
		next_product_id: null,
		management_url: 'https://apps.apple.com/account/subscriptions',
		...change,
	}
}

let events = 0

/** An event of `payer` RevenueCat holds, as its API lists it. */
function happened(
	payer: string,
	type: string,
	body: CustomerEvent['body'],
): CustomerEvent {
	events += 1
	const one: CustomerEvent = {
		id: `evt_${String(events)}`,
		type,
		body: {
			app_user_id: payer,
			environment: 'PRODUCTION',
			store: 'APP_STORE',
			...body,
		},
	}
	project.customer(payer).events.push(one)
	return one
}

/** What RevenueCat posts to the webhook for `one`. */
const payload = (one: CustomerEvent) =>
	JSON.stringify({
		api_version: '1.0',
		event: { ...one.body, id: one.id, type: one.type },
	})

it('sells a subscription in pounds, and gives its gems', async () => {
	const ada = await user('ada@example.com')
	project.customer(ada.id).subscriptions.push(held(ada.id))
	// The payer is in the UK: the App Store charged £9.99, RevenueCat's
	// `price` is its value in US dollars.
	const paid = happened(ada.id, 'INITIAL_PURCHASE', {
		product_id: 'pro_month_v2',
		transaction_id: `tx_${ada.id}`,
		period_type: 'NORMAL',
		price: 12.49,
		price_in_purchased_currency: 9.99,
		currency: 'GBP',
	})
	const body = payload(paid)
	//#region event
	// RevenueCat posts the event, signed; its job reads the payer's
	// subscriptions and events, and writes the row and the gems.
	const secret = project.webhookSecret
	const answer = await postEvent(test.url, body, { secret })
	expect(answer.status).toBe(200)
	await runJobs()
	expect(await Subscription.findMany({}, asMaster)).toMatchObject([
		{ product: 'pro', price: 'monthly', amount: 9_99, currency: 'GBP' },
	])
	expect(await Balance.findFirst({}, asMaster)).toMatchObject({ amount: 100 })
	//#endregion
	// The same event again gives nothing more.
	await postEvent(test.url, body, { secret, path: '/webhooks/revenuecat' })
	await runJobs()
	expect(await Balance.findFirst({}, asMaster)).toMatchObject({ amount: 100 })
	//#region page
	// What the payer paid, in their currency, and the moves of their gems.
	await welcome(ada)
	expect(await account(asUser(ada))).toStrictEqual({
		plans: ['pro monthly, £9.99: active'],
		moves: ['50 welcome', '100 subscription'],
	})
	//#endregion
	const bob = await user('bob@example.com')
	// Bob reads none of Ada's rows.
	expect(await account(asUser(bob))).toStrictEqual({ plans: [], moves: [] })
})

it('leaves an App Store subscription to its payer', async () => {
	const ada = await user('ada@example.com')
	project.customer(ada.id).subscriptions.push(held(ada.id))
	await syncPurchases.run({ as: asUser(ada) })
	//#region app-store
	// Only the payer ends what the App Store bills: the server sends them
	// to the store's page.
	await expect(endSubscriptions(ada)).rejects.toMatchObject({
		code: 'NOT_CANCELABLE',
		details: { store: 'app_store' },
	})
	expect(await managePage(ada)).toBe(
		'https://apps.apple.com/account/subscriptions',
	)
	//#endregion
})

it('ends a subscription paid on the web with its period', async () => {
	const ada = await user('ada@example.com')
	const web = held(ada.id, { store: 'rc_billing', management_url: null })
	project.customer(ada.id).subscriptions.push(web)
	await syncPurchases.run({ as: asUser(ada) })
	expect(await managePage(ada)).toBe(`https://pay.rev.cat/manage/sub_${ada.id}`)
	//#region cancel
	await endSubscriptions(ada)
	// The row says when it ends at once: at the end of the month paid.
	const end = new Date(web.current_period_ends_at ?? 0)
	expect(await Subscription.findMany({}, asMaster)).toMatchObject([
		{ status: 'active', willRenew: false, cancelAt: end },
	])
	//#endregion
	// Nothing renews any more: a second call changes nothing.
	const [row] = await Subscription.findMany({}, asMaster)
	await endOne(ada, row?.id ?? '')
	expect(project.customer(ada.id).subscriptions).toHaveLength(1)
})

it('syncs what the app bought, then spends the gems', async () => {
	const ada = await user('ada@example.com')
	const bought = project.customer(ada.id).purchases
	for (const product of ['gems_500', 'lifetime']) {
		bought.push({
			id: `pur_${product}`,
			customer_id: ada.id,
			product_id: `prod_${product}`,
			purchased_at: Date.now() - 60_000,
			quantity: 1,
			status: 'owned',
			environment: 'production',
			store: 'play_store',
			store_purchase_identifier: `GPA.${product}`,
		})
	}
	//#region spend
	// The app's SDK resolved the purchase; it asks the server at once,
	// before RevenueCat's event. 500 gems, of which 100 are spent.
	await syncPurchases.run({ as: asUser(ada) })
	await boost(ada)
	const gems = await Balance.findFirst({}, asMaster)
	expect(gems).toMatchObject({ credit: 'gems', amount: 400 })
	//#endregion
	for (const _ of [1, 2, 3, 4]) await boost(ada)
	await expect(boost(ada)).rejects.toMatchObject({
		code: 'NOT_ENOUGH_CREDITS',
		details: { credit: 'gems', balance: 0, needed: 100 },
	})
})

it('gives premium for a week, and takes it back', async () => {
	const ada = await user('ada@example.com')
	//#region grant
	// RevenueCat's promotional entitlement: a row of no product and no store
	// product, with the access.
	await giftPremium(ada)
	expect(await Subscription.findMany({}, asMaster)).toMatchObject([
		{ store: 'promotional', product: null, entitlements: ['premium'] },
	])
	await takeBackPremium(ada)
	expect(await Subscription.findMany({}, asMaster)).toMatchObject([
		{ store: 'promotional', givesAccess: false, status: 'expired' },
	])
	//#endregion
})

it('lists the catalog for a shop page', () => {
	expect(shopPage().purchases.map(({ key }) => key)).toStrictEqual([
		'gems500',
		'lifetime',
	])
	//#region catalog
	// What the code declares, without amounts: the app shows the store's.
	expect(shopPage().subscriptions[0]?.prices[0]).toStrictEqual({
		name: 'monthly',
		ids: ['pro_month', 'pro_month_v2'],
		gives: [{ credit: 'gems', amount: 100 }],
	})
	//#endregion
})

it('refuses an event RevenueCat did not sign', async () => {
	const ada = await user('ada@example.com')
	const body = payload(happened(ada.id, 'TEST', {}))
	//#region signature
	// An event signed with another secret gets 401, and is not stored.
	const forged = await postEvent(test.url, body, { secret: 'another-secret-x' })
	expect(forged.status).toBe(401)
	// `signature` gives the header RevenueCat sends, as
	// `x-revenuecat-webhook-signature`, for a request of the test's own.
	const header = signature(body, project.webhookSecret)
	expect(header).toMatch(/^t=\d+,v1=[\da-f]{64}$/u)
	//#endregion
})
