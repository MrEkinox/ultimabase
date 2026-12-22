// A payer subscribes through Checkout (D-371, D-373 points 7 and 8): the
// webhook's job writes the subscription, the payer comes back before it, or
// opens the portal to change or cancel.
import { asUser, runJobs } from '@ultimabase/testing'
import { Refused } from 'ultimabase'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { gatewayOf } from './accounts.ts'
import { stripe } from './index.ts'
import {
	billingTest,
	billingApp,
	gemPack,
	M,
	pro,
	Subscription,
	team,
	urls,
	User,
} from './test/billing-app.ts'

beforeAll(() => {
	vi.stubEnv('NODE_ENV', 'development')
})

const { app, fake } = billingApp()
const test = billingTest(app)

const signUp = (email = 'ada@example.com') =>
	User.create({ data: { email } }, M)

/** Pays the Checkout at `url`, then delivers Stripe's events and runs their jobs. */
async function paid(url: string): Promise<string> {
	const id = fake.pay(url)
	await fake.deliver(test.url)
	await runJobs()
	return id
}

const sessionOf = (url: string) => url.split('/').at(-1) ?? ''
/** The trial days the Checkout at `url` gives. */
const trialOf = (url: string) => fake.checkouts.get(sessionOf(url))?.trialDays
/** The customer at Stripe of the Checkout at `url`. */
const customerOf = (url: string) =>
	fake.customers.get(fake.checkouts.get(sessionOf(url))?.customerId ?? '')
/** The status of the payer's subscription. */
const statusOf = async ({ id }: { readonly id: string }) => {
	const where = { payer: { is: { id } } }
	return (await Subscription.findFirst({ where }, M))?.status
}
const aDate: unknown = expect.any(Date)

describe('stripe.checkout', () => {
	it('opens a Checkout the webhook then writes as a subscription', async () => {
		const ada = await signUp()
		const url = await stripe.checkout({
			payer: ada,
			product: pro,
			price: 'yearly',
			trialDays: 14,
			...urls,
		})
		expect(fake.checkouts.get(sessionOf(url))).toMatchObject({
			mode: 'subscription',
			lookupKey: 'pro.yearly',
			reference: ada.id,
			quantity: 1,
			trialDays: 14,
			successUrl: urls.successUrl,
		})
		const customer = customerOf(url)
		expect(customer?.profile).toStrictEqual({
			email: 'ada@example.com',
			name: null,
			locale: null,
		})
		const id = await paid(url)
		const where = { payer: { is: { id: ada.id } } }
		expect(await Subscription.findMany({ where }, M)).toMatchObject([
			{
				stripeId: id,
				product: 'pro',
				price: 'yearly',
				status: 'trialing',
				quantity: 1,
				// What the payer subscribed at, read from the row.
				amount: 99_00,
				every: 'year',
				everyCount: 1,
				cancelAt: null,
			},
		])
	})

	it('moves the card Checkout left on the subscription to its customer', async () => {
		const ada = await signUp()
		const url = await stripe.checkout({
			payer: ada,
			product: pro,
			price: 'monthly',
			...urls,
		})
		const id = fake.pay(url)
		const card = fake.subscriptions.get(id)?.card
		expect(card).toMatch(/^pm_/u)
		await fake.deliver(test.url)
		await runJobs()
		// The portal changes the customer's card: the renewal now charges it.
		expect(customerOf(url)?.card).toBe(card)
		expect(fake.subscriptions.get(id)?.card).toBeNull()
	})

	it('leaves the card of a subscription that ended before its sync', async () => {
		const ada = await signUp()
		const url = await stripe.checkout({
			payer: ada,
			product: pro,
			price: 'monthly',
			...urls,
		})
		const id = fake.pay(url)
		fake.update(id, { status: 'incomplete_expired' })
		await fake.deliver(test.url)
		await runJobs()
		expect(customerOf(url)?.card).toBeNull()
		expect(fake.subscriptions.get(id)?.card).toMatch(/^pm_/u)
	})

	it('takes a product’s only price by default, and refuses a wrong one', async () => {
		const ada = await signUp()
		const url = await stripe.checkout({ payer: ada, product: team, ...urls })
		expect(fake.checkouts.get(sessionOf(url))?.lookupKey).toBe('team.monthly')
		await expect(
			stripe.checkout({ payer: ada, product: pro, ...urls }),
		).rejects.toThrow("pro's price is one of monthly, yearly.")
		await expect(
			stripe.checkout({ payer: ada, product: team, quantity: 0, ...urls }),
		).rejects.toThrow('stripe.checkout: quantity is a positive integer.')
	})

	it('refuses a product the plugin was not given', async () => {
		const ada = await signUp()
		const other = { ...pro }
		await expect(
			stripe.checkout({ payer: ada, product: other, ...urls }),
		).rejects.toThrow("pro is not in stripePlugin's products.")
	})

	it('refuses a payer that is not a row', async () => {
		await expect(
			stripe.checkout({ payer: { id: 'gone' }, product: team, ...urls }),
		).rejects.toMatchObject({ code: 'NOT_FOUND' })
	})

	it('expires the Checkouts a payer left open, so two tabs cannot both pay', async () => {
		const ada = await signUp()
		const first = await stripe.checkout({ payer: ada, product: team, ...urls })
		const second = await stripe.checkout({ payer: ada, product: team, ...urls })
		expect(fake.checkouts.get(sessionOf(first))?.status).toBe('expired')
		expect(() => fake.pay(first)).toThrow(`${first} is not open.`)
		await paid(second)
		expect(await Subscription.count({}, M)).toBe(1)
		// One customer for the payer, whatever the number of Checkouts.
		expect(customerOf(first)).toBe(customerOf(second))
	})

	it('gives the payer a new customer when Stripe deleted it', async () => {
		const ada = await signUp()
		const paidUrl = await stripe.checkout({
			payer: ada,
			product: team,
			...urls,
		})
		await paid(paidUrl)
		// Another subscriber, whom the deletion leaves alone.
		const bob = await User.create({ data: { email: 'bob@x.test' } }, M)
		await paid(await stripe.checkout({ payer: bob, product: team, ...urls }))
		const deleted = customerOf(paidUrl)?.id ?? ''
		fake.deleteCustomer(deleted)
		await fake.deliver(test.url)
		await runJobs()
		expect(await statusOf(ada)).toBe('canceled')
		expect(await statusOf(bob)).toBe('active')
		const url = await stripe.checkout({ payer: ada, product: team, ...urls })
		expect(customerOf(url)).toMatchObject({ deleted: false })
		expect(customerOf(url)?.id).not.toBe(deleted)
	})

	it('gives a deleted customer’s payer a new one, even before its event', async () => {
		const ada = await signUp()
		const first = await stripe.checkout({ payer: ada, product: team, ...urls })
		await paid(first)
		const deleted = customerOf(first)?.id ?? ''
		fake.deleteCustomer(deleted)
		const url = await stripe.checkout({ payer: ada, product: team, ...urls })
		expect(customerOf(url)).toMatchObject({ deleted: false })
		expect(customerOf(url)?.id).not.toBe(deleted)
		// Its event finds no customer any more: the checkout ended its rows.
		await fake.deliver(test.url)
		await runJobs()
		expect(await Subscription.findMany({}, M)).toMatchObject([
			{ status: 'canceled', canceledAt: aDate },
		])
	})

	it('gives one customer to a payer checking out twice at once', async () => {
		const ada = await signUp()
		const [first, second] = await Promise.all([
			stripe.checkout({ payer: ada, product: team, ...urls }),
			stripe.checkout({ payer: ada, product: gemPack, ...urls }),
		])
		expect(customerOf(first)?.id).toMatch(/^cus_/u)
		expect(customerOf(first)?.id).toBe(customerOf(second ?? '')?.id)
	})

	it('gives a payer whose profile changed a new customer when Stripe deleted it', async () => {
		const ada = await signUp()
		const first = await stripe.checkout({ payer: ada, product: team, ...urls })
		const deleted = customerOf(first)?.id ?? ''
		fake.deleteCustomer(deleted)
		const where = { id: ada.id }
		await User.update({ where, data: { email: 'ada@lovelace.test' } }, M)
		const url = await stripe.checkout({ payer: ada, product: team, ...urls })
		expect(customerOf(url)).toMatchObject({
			deleted: false,
			profile: { email: 'ada@lovelace.test' },
		})
		expect(customerOf(url)?.id).not.toBe(deleted)
		await fake.deliver(test.url)
		await runJobs()
	})

	it('creates the customer again when its first Checkout failed and the profile changed', async () => {
		const ada = await signUp()
		// Stripe creates the customer, then fails to open the Checkout: the
		// customer's row rolls back.
		const gateway = gatewayOf(fake.secret)
		vi.spyOn(gateway, 'openCheckout').mockRejectedValueOnce(new Error('down'))
		const opening = stripe.checkout({ payer: ada, product: team, ...urls })
		await expect(opening).rejects.toThrow('down')
		const where = { id: ada.id }
		await User.update({ where, data: { email: 'ada@lovelace.test' } }, M)
		const url = await stripe.checkout({ payer: ada, product: team, ...urls })
		expect(customerOf(url)?.profile.email).toBe('ada@lovelace.test')
	})

	it('updates the customer’s profile when the payer’s changed', async () => {
		const ada = await signUp()
		const first = await stripe.checkout({ payer: ada, product: team, ...urls })
		const where = { id: ada.id }
		await User.update({ where, data: { email: 'ada@lovelace.test' } }, M)
		const url = await stripe.checkout({ payer: ada, product: gemPack, ...urls })
		expect(customerOf(url)?.id).toBe(customerOf(first)?.id)
		expect(customerOf(url)?.profile.email).toBe('ada@lovelace.test')
	})

	it('pushes the payer’s new profile without a Checkout', async () => {
		const ada = await signUp()
		const url = await stripe.checkout({ payer: ada, product: team, ...urls })
		const where = { id: ada.id }
		const data = { email: 'ada@lovelace.test' }
		// The payer's own write: the plugin refuses only its billing models'.
		await User.update({ where, data }, { as: asUser(ada) })
		await runJobs()
		expect(customerOf(url)?.profile).toStrictEqual({
			email: 'ada@lovelace.test',
			name: null,
			locale: null,
		})
	})

	it('creates no customer for a payer who never paid', async () => {
		const ada = await signUp()
		const before = fake.customers.size
		const where = { id: ada.id }
		await User.update({ where, data: { email: 'ada@lovelace.test' } }, M)
		await runJobs()
		expect(fake.customers.size).toBe(before)
	})

	it('leaves a customer Stripe deleted to its sync', async () => {
		const ada = await signUp()
		const url = await stripe.checkout({ payer: ada, product: team, ...urls })
		const deleted = customerOf(url)?.id ?? ''
		fake.deleteCustomer(deleted)
		const before = fake.customers.size
		const where = { id: ada.id }
		await User.update({ where, data: { email: 'ada@lovelace.test' } }, M)
		await runJobs()
		expect(fake.customers.size).toBe(before)
		expect(customerOf(url)?.profile.email).toBe('ada@example.com')
	})

	it('speaks the payer’s language, on Checkout and the portal', async () => {
		const data = { email: 'ada@example.com', lang: 'fr-BE' }
		const ada = await User.create({ data }, M)
		const url = await stripe.checkout({ payer: ada, product: team, ...urls })
		expect(fake.checkouts.get(sessionOf(url))?.locale).toBe('fr-BE')
		await paid(url)
		await stripe.portal({ payer: ada })
		expect(fake.portalSessions.at(-1)?.locale).toBe('fr-BE')
	})

	it('gives the price’s trial on a payer’s first subscription only', async () => {
		const ada = await signUp()
		const yearly = {
			payer: ada,
			product: pro,
			price: 'yearly',
			...urls,
		} as const
		expect(trialOf(await stripe.checkout(yearly))).toBe(30)
		expect(
			trialOf(await stripe.checkout({ ...yearly, trialDays: 0 })),
		).toBeNull()
		const monthly = { ...yearly, price: 'monthly' } as const
		expect(trialOf(await stripe.checkout(monthly))).toBeNull()
		await paid(await stripe.checkout(monthly))
		// A payer who subscribed once, even to another price, has had theirs.
		expect(trialOf(await stripe.checkout(yearly))).toBeNull()
		expect(trialOf(await stripe.checkout({ ...yearly, trialDays: 7 }))).toBe(7)
	})

	it('shows the application’s text by the terms checkbox', async () => {
		const ada = await signUp()
		const acceptance = 'I accept the [terms](https://app.test/terms).'
		const args = { payer: ada, product: team, ...urls }
		const url = await stripe.checkout({ ...args, terms: { acceptance } })
		expect(fake.checkouts.get(sessionOf(url))?.terms).toStrictEqual({
			acceptance,
		})
		const plain = await stripe.checkout({ ...args, terms: true })
		expect(fake.checkouts.get(sessionOf(plain))?.terms).toStrictEqual({
			acceptance: null,
		})
		for (const text of [' ', 'x'.repeat(1201)]) {
			await expect(
				stripe.checkout({ ...args, terms: { acceptance: text } }),
			).rejects.toThrow('terms.acceptance is a text of 1 to 1,200 characters')
		}
	})

	it('shows the terms text in the page’s language, else its default', async () => {
		const acceptance = {
			default: 'I accept the terms.',
			fr: 'J’accepte les conditions.',
			'pt-BR': 'Aceito os termos.',
		}
		// The page's own locale, its language, then the default.
		const pages = [
			['pt-BR', 'Aceito os termos.'],
			['fr-CA', 'J’accepte les conditions.'],
			['fr-BE', 'J’accepte les conditions.'],
			['de', 'I accept the terms.'],
			['xx-unknown', 'I accept the terms.'],
		] as const
		for (const [lang, text] of pages) {
			const data = { email: `${lang}@example.com`, lang }
			const payer = await User.create({ data }, M)
			const args = { payer, product: team, terms: { acceptance }, ...urls }
			const url = await stripe.checkout(args)
			expect(fake.checkouts.get(sessionOf(url))?.terms).toStrictEqual({
				acceptance: text,
			})
		}
		const ada = await signUp()
		const args = { payer: ada, product: team, ...urls }
		for (const key of ['en-gb', 'fr_FR', 'auto']) {
			const texts = { ...acceptance, [key]: 'Text.' }
			await expect(
				stripe.checkout({ ...args, terms: { acceptance: texts } }),
			).rejects.toThrow(
				`terms.acceptance's key '${key}' is not a canonical locale`,
			)
		}
		const empty = { ...acceptance, fr: '' }
		await expect(
			stripe.checkout({ ...args, terms: { acceptance: empty } }),
		).rejects.toThrow('terms.acceptance is a text of 1 to 1,200 characters')
	})
})

describe('stripe.syncCheckout', () => {
	it('writes what the payer paid when it comes back, before the webhook', async () => {
		const ada = await signUp()
		const url = await stripe.checkout({ payer: ada, product: team, ...urls })
		fake.pay(url)
		await stripe.syncCheckout(sessionOf(url), ada)
		expect(await Subscription.findMany({}, M)).toMatchObject([
			{ product: 'team', price: 'monthly', status: 'active' },
		])
		const written = await Subscription.findMany({}, M)
		// The webhook's event, a minute later, finds it written already and
		// writes nothing: the model's hooks run on a change only.
		vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 })
		await fake.deliver(test.url)
		await runJobs()
		vi.useRealTimers()
		expect(await Subscription.findMany({}, M)).toStrictEqual(written)
	})

	it('finds no Checkout of another payer, nor an unknown one', async () => {
		const ada = await signUp()
		const bob = await signUp('bob@example.com')
		const url = await stripe.checkout({ payer: ada, product: team, ...urls })
		await expect(
			stripe.syncCheckout(sessionOf(url), bob),
		).rejects.toMatchObject({ code: 'NOT_FOUND' })
		await expect(stripe.syncCheckout('cs_unknown', ada)).rejects.toMatchObject({
			code: 'NOT_FOUND',
		})
	})
})

describe('stripe.portal', () => {
	it('opens the portal, its plan picker, its change and cancel confirmations, and its payment method form', async () => {
		const ada = await signUp()
		const id = await paid(
			await stripe.checkout({
				payer: ada,
				product: pro,
				price: 'monthly',
				...urls,
			}),
		)
		const opened = fake.portalSessions.length
		const url = await stripe.portal({ payer: ada })
		expect(url).toMatch(/^https:\/\/billing\.stripe\.test\//)
		await stripe.portal({
			payer: ada,
			open: 'change',
			product: team,
			price: 'monthly',
			returnUrl: 'https://app.test/plans',
		})
		await stripe.portal({ payer: ada, open: 'change' })
		await stripe.portal({ payer: ada, open: 'cancel' })
		await stripe.portal({ payer: ada, open: 'paymentMethod' })
		const [portal] = fake.portals.keys()
		expect(fake.portalSessions.slice(opened)).toMatchObject([
			{
				configuration: portal,
				returnUrl: 'https://app.test/account',
				flow: { kind: 'home' },
			},
			{
				returnUrl: 'https://app.test/plans',
				flow: { kind: 'change', subscriptionId: id, lookupKey: 'team.monthly' },
			},
			// The plan picker: no price named (D-403).
			{ flow: { kind: 'change', subscriptionId: id } },
			{ flow: { kind: 'cancel', subscriptionId: id } },
			{ flow: { kind: 'paymentMethod' } },
		])
		// No price at all: a lookup key would open a move, not the picker.
		expect(fake.portalSessions[opened + 2]?.flow).toStrictEqual({
			kind: 'change',
			subscriptionId: id,
		})
	})

	it('refuses a deep link without a live subscription, or an unknown page', async () => {
		const ada = await signUp()
		await expect(
			stripe.portal({ payer: ada, open: 'cancel' }),
		).rejects.toMatchObject({ code: 'NOT_SUBSCRIBED' })
		await expect(
			stripe.portal({
				payer: ada,
				open: 'cancel',
				// @ts-expect-error: one page at a time; a product is a change's.
				product: team,
			}),
		).rejects.toMatchObject({ code: 'NOT_SUBSCRIBED' })
		await expect(
			// @ts-expect-error: a price comes with its product (D-403).
			stripe.portal({ payer: ada, open: 'change', price: 'monthly' }),
		).rejects.toThrow(
			'stripe.portal: price is a price of product; give product too.',
		)
		await expect(
			// @ts-expect-error: a page the portal does not open.
			stripe.portal({ payer: ada, open: 'invoices' }),
		).rejects.toThrow(
			'stripe.portal opens change, cancel or paymentMethod, not invoices.',
		)
	})

	it('asks which subscription when the payer has several', async () => {
		const ada = await signUp()
		await paid(await stripe.checkout({ payer: ada, product: team, ...urls }))
		const second = await paid(
			await stripe.checkout({
				payer: ada,
				product: pro,
				price: 'monthly',
				...urls,
			}),
		)
		const unnamed = stripe.portal({ payer: ada, open: 'cancel' })
		await expect(unnamed).rejects.toBeInstanceOf(Refused)
		await expect(unnamed).rejects.toThrow(
			'stripe.portal: the payer has several live subscriptions; name the one with subscription, a Subscription row’s id.',
		)
		const row = await Subscription.findUniqueOrThrow(
			{ where: { stripeId: second } },
			M,
		)
		await stripe.portal({
			payer: ada,
			open: 'cancel',
			subscription: row.id,
		})
		expect(fake.portalSessions.at(-1)?.flow).toStrictEqual({
			kind: 'cancel',
			subscriptionId: second,
		})
	})

	it('leaves the payer’s open Checkout open', async () => {
		const ada = await signUp()
		await paid(await stripe.checkout({ payer: ada, product: team, ...urls }))
		// A purchase waits in another tab while the payer opens the portal.
		const url = await stripe.checkout({ payer: ada, product: gemPack, ...urls })
		await stripe.portal({ payer: ada })
		expect(fake.checkouts.get(sessionOf(url))?.status).toBe('open')
	})

	it('follows what the payer changed on the portal', async () => {
		const ada = await signUp()
		const id = await paid(
			await stripe.checkout({
				payer: ada,
				product: pro,
				price: 'monthly',
				...urls,
			}),
		)
		const at = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
		fake.update(id, {
			cancelAt: at,
			scheduled: { product: 'pro', price: 'yearly', at },
		})
		await fake.deliver(test.url)
		await runJobs()
		expect(await Subscription.findMany({}, M)).toMatchObject([
			{
				status: 'active',
				cancelAt: at,
				scheduledProduct: 'pro',
				scheduledPrice: 'yearly',
				scheduledAt: at,
			},
		])
	})
})
