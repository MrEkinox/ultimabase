// One application on both payment plugins (D-462, D-464): the web pays
// through Stripe, the apps through RevenueCat, and a payer keeps one
// balance, whichever plugin defined its models.
import { httpPlugin } from '@ultimabase/http'
import { jobsPlugin } from '@ultimabase/jobs'
import * as web from '@ultimabase/stripe'
import { fakeStripe } from '@ultimabase/stripe/testing'
import { runJobs, testApplication } from '@ultimabase/testing'
import { defineApp, defineEnum, defineModel, master, memory } from 'ultimabase'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
	defineBalance,
	defineCredit,
	definePurchase,
	defineProduct,
	revenueCat,
	revenueCatPlugin,
} from './index.ts'
import { deliver, event, fakeProject, purchase } from './test/app.ts'

const M = { as: master }
const User = defineModel({
	name: 'User',
	use: [web.stripePayer()],
	fields: (f) => ({ email: f.string() }),
})
const Pack = defineEnum('Pack', ['gemPack'])
const WebPurchase = web.definePurchase({
	name: 'WebPurchase',
	payer: () => User,
	product: Pack,
})
const AppPurchase = definePurchase({
	name: 'AppPurchase',
	payer: () => User,
	product: Pack,
})
// One balance and one history, each from either plugin (D-464 point 3).
const Balance = defineBalance({ name: 'Balance', owner: () => User })
const CreditHistory = web.defineCreditHistory({
	name: 'CreditHistory',
	owner: () => User,
})

const gems = defineCredit({ key: 'gems' })
const webPack = web.defineProduct({
	key: 'gemPack',
	name: '500 gems',
	price: { amount: 4_90 },
	gives: [gems(500)],
})
const stripe = fakeStripe()
const store = fakeProject()
const app = defineApp({
	database: memory(),
	models: [User, WebPurchase, AppPurchase, Balance, CreditHistory],
	plugins: [
		httpPlugin(),
		jobsPlugin({ jobs: [] }),
		web.stripePlugin({
			keys: { secret: stripe.secret, webhook: stripe.webhookSecret },
			currency: 'eur',
			portal: { returnUrl: 'https://app.test/account' },
			products: [webPack],
		}),
		revenueCatPlugin({
			projectId: store.projectId,
			keys: { secret: store.secret, webhook: store.webhookSecret },
			products: [
				defineProduct({
					key: 'gemPack',
					ids: ['gems_500'],
					gives: [gems(500)],
				}),
			],
		}),
	],
})
const test = testApplication(app)

beforeAll(() => {
	vi.stubEnv('NODE_ENV', 'development')
})

const gemsOf = async (owner: { readonly id: string }) => {
	const where = { owner: { is: { id: owner.id } }, credit: 'gems' }
	return (await Balance.findFirst({ where }, M))?.amount ?? 0
}
/** Ada pays a gem pack on the web; the Stripe payment's id. */
const paidOnTheWeb = async (ada: { readonly id: string }): Promise<string> => {
	const url = await web.stripe.checkout({
		payer: ada,
		product: webPack,
		successUrl: 'https://app.test/paid',
		cancelUrl: 'https://app.test/shop',
	})
	const id = stripe.pay(url)
	await stripe.deliver(test.url)
	await runJobs()
	return id
}
/** RevenueCat holds `bought`, and says so to the application. */
const paidInTheApp = async (
	ada: { readonly id: string },
	bought: ReturnType<typeof purchase>,
): Promise<void> => {
	store.customer(ada.id).purchases.push(bought)
	const said = event(ada.id, 'NON_RENEWING_PURCHASE', {
		product_id: 'gems_500',
		transaction_id: bought.store_purchase_identifier,
	})
	expect((await deliver(store, test.url, said)).status).toBe(200)
	await runJobs()
}

describe('a payer on Stripe and RevenueCat', () => {
	it('keeps one balance, which either plugin spends', async () => {
		const ada = await User.create({ data: { email: 'ada@example.com' } }, M)
		await paidOnTheWeb(ada)
		await paidInTheApp(ada, purchase(ada.id, 'gems_500'))
		expect(await gemsOf(ada)).toBe(1_000)
		await web.stripe.spend(ada, gems(300), { reason: 'sword' })
		await revenueCat.spend(ada, gems(300), { reason: 'shield' })
		expect(await gemsOf(ada)).toBe(400)
		expect(await WebPurchase.count({}, M)).toBe(1)
		expect(await AppPurchase.count({}, M)).toBe(1)
	})

	it('is given a Stripe payment both plugins read once (D-462 point 4)', async () => {
		const ada = await User.create({ data: { email: 'ada@example.com' } }, M)
		const payment = await paidOnTheWeb(ada)
		// RevenueCat's Stripe integration tracks the same payment.
		const tracked = purchase(ada.id, 'gems_500', {
			store: 'stripe',
			store_purchase_identifier: payment,
		})
		await paidInTheApp(ada, tracked)
		expect(await gemsOf(ada)).toBe(500)
		expect(await AppPurchase.findMany({}, M)).toMatchObject([
			{ store: 'stripe', product: 'gemPack' },
		])
	})
})
