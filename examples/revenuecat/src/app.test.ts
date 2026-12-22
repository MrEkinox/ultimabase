// On a RevenueCat project in memory: a user subscribes in the App Store,
// paying in pounds, buys gems in the app and spends them; another pays on
// the web and has the server end the subscription; RevenueCat's signed
// events reach the application's webhook.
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

const user = async (email: string) => User.create({ data: { email } }, asMaster)

it('sells a subscription in pounds, and gives its gems', async () => {
	const ada = await user('ada@example.com')
	//#region event
	// The payer is in the UK: the App Store charges £9.99.
	const price = { amount: 9_99, currency: 'GBP' }
	const pro = project.buy(ada, 'pro_month_v2', price)
	await project.deliver(test.url)
	await runJobs()
	expect(await Subscription.findMany({}, asMaster)).toMatchObject([
		{ product: 'pro', price: 'monthly', amount: 9_99, currency: 'GBP' },
	])
	expect(await Balance.findFirst({}, asMaster)).toMatchObject({ amount: 100 })
	//#endregion
	//#region page
	// What the payer paid, in their currency, and the moves of their gems.
	await welcome(ada)
	expect(await account(asUser(ada))).toStrictEqual({
		plans: ['pro monthly, £9.99: active'],
		moves: ['50 welcome', '100 subscription'],
	})
	//#endregion
	//#region renew
	// The store renews it, which gives the month's gems, then refunds that
	// payment, which takes them back and ends the access.
	project.renew(pro)
	await project.deliver(test.url)
	await runJobs()
	expect(await Balance.findFirst({}, asMaster)).toMatchObject({ amount: 250 })
	project.refund(pro)
	await project.deliver(test.url)
	await runJobs()
	expect(await Balance.findFirst({}, asMaster)).toMatchObject({ amount: 150 })
	//#endregion
	expect(await Subscription.findMany({}, asMaster)).toMatchObject([
		{ status: 'expired', givesAccess: false },
	])
	const bob = await user('bob@example.com')
	// Bob reads none of Ada's rows.
	expect(await account(asUser(bob))).toStrictEqual({ plans: [], moves: [] })
})

it('leaves an App Store subscription to its payer', async () => {
	const ada = await user('ada@example.com')
	project.buy(ada, 'pro_month_v2')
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
	const until = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
	const web = project.buy(ada, 'pro_month_v2', { store: 'rc_billing', until })
	await syncPurchases.run({ as: asUser(ada) })
	expect(await managePage(ada)).toBe(`https://pay.rev.cat/manage/${web}`)
	//#region cancel
	await endSubscriptions(ada)
	// The row says at once when it ends: at the end of the period paid.
	expect(await Subscription.findMany({}, asMaster)).toMatchObject([
		{ status: 'active', willRenew: false, cancelAt: until },
	])
	//#endregion
	// Nothing renews any more: a second call changes nothing.
	const [row] = await Subscription.findMany({}, asMaster)
	await endOne(ada, row?.id ?? '')
	expect(project.customer(ada.id).subscriptions).toHaveLength(1)
})

it('syncs what the app bought, then spends the gems', async () => {
	const ada = await user('ada@example.com')
	for (const product of ['gems_500', 'lifetime']) {
		project.buy(ada, product, { store: 'play_store' })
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
	const event = { id: 'evt_test', type: 'TEST', app_user_id: ada.id }
	const body = JSON.stringify({ api_version: '1.0', event })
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
