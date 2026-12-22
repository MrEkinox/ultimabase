// A catalog in several currencies (D-471): the page a payer pays on, what
// the billing rows then hold, and the catalog a client reads in its own.
import { runJobs } from '@ultimabase/testing'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { gatewayOf } from './accounts.ts'
import { definePurchase, defineSubscription } from './billing.ts'
import { stripe } from './index.ts'
import { defineProduct } from './product.ts'
import {
	Balance,
	billingApp,
	billingTest,
	CreditHistory,
	gemPack as inEurosOnly,
	gems,
	M,
	Pack,
	Period,
	Plan,
	Purchase,
	Subscription,
	urls,
	User,
} from './test/billing-app.ts'

const pro = defineProduct({
	key: 'pro',
	name: 'Pro',
	prices: {
		monthly: {
			amount: { eur: 9_90, gbp: 8_90 },
			every: 'month',
			gives: [gems(100)],
		},
		yearly: { amount: { eur: 99_00, gbp: 89_00 }, every: 'year' },
	},
})
const team = defineProduct({
	key: 'team',
	name: 'Team',
	prices: { monthly: { amount: { gbp: 26_00, eur: 29_00 }, every: 'month' } },
})
const gemPack = defineProduct({
	key: 'gemPack',
	name: '500 gems',
	price: { amount: { eur: 4_90, gbp: 4_50, jpy: 800 } },
	gives: [gems(500)],
})
const products = [pro, team, gemPack]

// The start applies the catalog to the fake's account.
beforeAll(() => {
	vi.stubEnv('NODE_ENV', 'development')
})

const signUp = async () => User.create({ data: { email: 'ada@test.dev' } }, M)

const subscriptions = () => Subscription.findMany({}, M)

const held = async () => [
	(await subscriptions()).map(({ currency }) => currency),
	(await Purchase.findMany({}, M)).map(({ currency }) => currency),
]

describe('stripe.checkout', () => {
	const { app, fake } = billingApp({ products })
	const test = billingTest(app)
	let ada: { readonly id: string }
	beforeEach(async () => {
		ada = await signUp()
	})

	const opened = (url: string) =>
		fake.checkouts.get(url.split('/').at(-1) ?? '')
	const synced = async () => {
		await fake.deliver(test.url)
		await runJobs()
	}
	/** Pays the Checkout at `url`, from a country whose currency is `currency`. */
	const paid = async (url: string, currency?: string) => {
		const id = fake.pay(url, currency === undefined ? {} : { currency })
		await synced()
		return id
	}
	const monthly = (currency?: string) =>
		stripe.checkout({
			payer: ada,
			product: pro,
			price: 'monthly',
			...(currency !== undefined && { currency }),
			...urls,
		})
	const pack = (currency?: string) =>
		stripe.checkout({
			payer: ada,
			product: gemPack,
			quantity: 2,
			...(currency !== undefined && { currency }),
			...urls,
		})

	it('subscribes in the asked currency, whose amount the row holds', async () => {
		const url = await monthly('gbp')
		expect(opened(url)?.currency).toBe('gbp')
		// The page's currency wins over the payer's country.
		await paid(url, 'eur')
		expect(await subscriptions()).toMatchObject([
			{ product: 'pro', price: 'monthly', amount: 8_90, currency: 'gbp' },
		])
	})

	it('leaves Stripe to pick the payer’s own currency, else the default', async () => {
		const url = await monthly()
		expect(opened(url)?.currency).toBeNull()
		await paid(url, 'gbp')
		await paid(await pack(), 'jpy')
		// No price is in dollars: Stripe falls back to euros.
		await paid(await pack(), 'usd')
		expect(await subscriptions()).toMatchObject([
			{ amount: 8_90, currency: 'gbp' },
		])
		const purchases = await Purchase.findMany({}, M)
		expect(
			purchases
				.map(({ amount, currency }) => `${String(currency)} ${String(amount)}`)
				.toSorted((a, b) => a.localeCompare(b)),
		).toStrictEqual(['eur 980', 'jpy 1600'])
	})

	it('refuses a currency nothing is sold in, before any request', async () => {
		const before = fake.checkouts.size
		for (const currency of ['usd', 'GBP', '', 'constructor']) {
			await expect(monthly(currency)).rejects.toMatchObject({
				code: 'CURRENCY_NOT_SOLD',
			})
		}
		expect(fake.checkouts.size).toBe(before)
	})

	it('sells a product in the default currency when it lacks the asked one', async () => {
		// The gem pack is in yen; the subscriptions are not.
		const url = await monthly('jpy')
		expect(opened(url)?.currency).toBe('eur')
		await paid(url)
		expect(await subscriptions()).toMatchObject([
			{ amount: 9_90, currency: 'eur' },
		])
	})

	it('opens a further subscription in the live one’s currency, and refuses another', async () => {
		const id = await paid(await monthly('gbp'))
		const further = { payer: ada, product: team, ...urls }
		expect(opened(await stripe.checkout(further))?.currency).toBe('gbp')
		const asked = await stripe.checkout({ ...further, currency: 'gbp' })
		expect(opened(asked)?.currency).toBe('gbp')
		await expect(
			stripe.checkout({ ...further, currency: 'eur' }),
		).rejects.toMatchObject({ code: 'CURRENCY_MISMATCH' })
		// A payment is free of it, and so is a payer whose subscription ended.
		expect(opened(await pack('eur'))?.currency).toBe('eur')
		expect(opened(await pack())?.currency).toBeNull()
		fake.update(id, { status: 'canceled' })
		const after = await stripe.checkout({ ...further, currency: 'eur' })
		expect(opened(after)?.currency).toBe('eur')
	})

	it('refuses a further subscription not sold in the live one’s currency', async () => {
		const id = await paid(await monthly())
		// Subscribed in dollars, which the catalog sold once.
		fake.update(id, { currency: 'usd' })
		await expect(
			stripe.checkout({ payer: ada, product: team, ...urls }),
		).rejects.toMatchObject({ code: 'CURRENCY_MISMATCH' })
	})

	it('fills the currency of a row written before the field was', async () => {
		const id = await paid(await monthly('gbp'))
		await paid(await pack('gbp'))
		// What the migration leaves: the column, and no value.
		await Subscription.updateMany({ where: {}, data: { currency: null } }, M)
		await Purchase.updateMany({ where: {}, data: { currency: null } }, M)
		expect(await held()).toStrictEqual([[null], [null]])
		fake.update(id, {})
		await synced()
		expect(await held()).toStrictEqual([['gbp'], ['gbp']])
	})
})

describe('a model with a currency of its own', () => {
	// Declared before the plugin had the field: the application writes it.
	const Own = defineSubscription({
		name: 'OwnSubscription',
		payer: () => User,
		product: Plan,
		price: Period,
		fields: (f) => ({ currency: f.string({ default: 'EURO' }) }),
	}).with({ access: {} })
	const OwnPurchase = definePurchase({
		name: 'OwnPurchase',
		payer: () => User,
		product: Pack,
		fields: (f) => ({ currency: f.string({ optional: true }) }),
	}).with({ access: {} })
	const { app, fake } = billingApp({ products }, false, [
		User,
		Own,
		OwnPurchase,
		Balance,
		CreditHistory,
	])
	const test = billingTest(app)

	it('keeps it, and the plugin leaves it alone', async () => {
		const payer = await signUp()
		const args = { payer, currency: 'gbp', ...urls }
		fake.pay(await stripe.checkout({ ...args, product: team }))
		fake.pay(await stripe.checkout({ ...args, product: gemPack }))
		await fake.deliver(test.url)
		await runJobs()
		expect(await Own.findMany({}, M)).toMatchObject([
			{ amount: 26_00, currency: 'EURO' },
		])
		expect(await OwnPurchase.findMany({}, M)).toMatchObject([
			{ amount: 4_50, currency: null },
		])
	})
})

/** Each price of the catalog, as `pro.monthly 890 gbp`. */
const listed = (view: ReturnType<typeof stripe.catalog>) => [
	...view.subscriptions.flatMap(({ key, prices }) =>
		prices.map(
			({ name, amount, currency }) =>
				`${key}.${name} ${String(amount)} ${currency}`,
		),
	),
	...view.purchases.map(
		({ key, amount, currency }) => `${key} ${String(amount)} ${currency}`,
	),
]

describe('stripeCatalog', () => {
	const { app } = billingApp({ catalog: true, products }, true)
	const test = billingTest(app)
	const query = async (text: string): Promise<unknown> => {
		const response = await fetch(`${test.url}/graphql`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ query: text }),
		})
		return response.json()
	}
	const rest = (search: string) =>
		fetch(`${test.url}/api/functions/stripeCatalog${search}`)

	it('answers in the default currency, else in the asked one', () => {
		expect(listed(stripe.catalog())).toStrictEqual([
			'pro.monthly 990 eur',
			'pro.yearly 9900 eur',
			'team.monthly 2900 eur',
			'gemPack 490 eur',
		])
		expect(listed(stripe.catalog('gbp'))).toStrictEqual([
			'pro.monthly 890 gbp',
			'pro.yearly 8900 gbp',
			'team.monthly 2600 gbp',
			'gemPack 450 gbp',
		])
		// Not sold in yen: what the payer would pay, in its own currency.
		expect(listed(stripe.catalog('jpy'))).toStrictEqual([
			'pro.monthly 990 eur',
			'pro.yearly 9900 eur',
			'team.monthly 2900 eur',
			'gemPack 800 jpy',
		])
	})

	it('takes the currency over GraphQL and REST', async () => {
		const packs = '{ purchases { amount currency } }'
		const inPounds = { purchases: [{ amount: 4_50, currency: 'gbp' }] }
		expect(
			await query(`{ stripeCatalog(currency: "gbp") ${packs} }`),
		).toStrictEqual({ data: { stripeCatalog: inPounds } })
		expect(await query(`{ stripeCatalog ${packs} }`)).toMatchObject({
			data: { stripeCatalog: { purchases: [{ currency: 'eur' }] } },
		})
		// A client's variable left null, as one left out.
		expect(
			await query(`{ stripeCatalog(currency: null) ${packs} }`),
		).toMatchObject({
			data: { stripeCatalog: { purchases: [{ currency: 'eur' }] } },
		})
		const response = await rest('?currency=gbp')
		expect(await response.json()).toStrictEqual(stripe.catalog('gbp'))
	})

	it('refuses a currency nothing is sold in, on each transport', async () => {
		for (const currency of ['usd', 'constructor']) {
			expect(() => stripe.catalog(currency)).toThrow(
				'Nothing is sold in this currency.',
			)
			const response = await rest(`?currency=${currency}`)
			expect(response.status).toBe(400)
			expect(await response.json()).toMatchObject({
				code: 'CURRENCY_NOT_SOLD',
			})
			expect(
				await query(
					`{ stripeCatalog(currency: "${currency}") { purchases { key } } }`,
				),
			).toMatchObject({
				errors: [{ extensions: { code: 'CURRENCY_NOT_SOLD' } }],
			})
		}
	})
})

describe('fakeStripe', () => {
	const { app, fake } = billingApp({ products: [inEurosOnly] })
	billingTest(app)

	it('refuses to pay in what is not a currency', async () => {
		const url = await stripe.checkout({
			payer: await signUp(),
			product: inEurosOnly,
			...urls,
		})
		expect(() => fake.pay(url, { currency: 'GBP' })).toThrow(
			'GBP is not a lowercase ISO code, as gbp.',
		)
		// A refused payment leaves the Checkout open.
		expect(fake.pay(url, { currency: 'gbp' })).toMatch(/^pi_/u)
	})

	it('refuses a Checkout in a currency its price lacks, as Stripe does', async () => {
		const url = await stripe.checkout({
			payer: await signUp(),
			product: inEurosOnly,
			...urls,
		})
		const checkout = fake.checkouts.get(url.split('/').at(-1) ?? '')
		if (checkout === undefined) throw new Error('No Checkout.')
		await expect(
			gatewayOf(fake.secret).openCheckout({ ...checkout, currency: 'gbp' }),
		).rejects.toThrow(/^The price price_\d+ has no amount in gbp\.$/u)
	})
})
