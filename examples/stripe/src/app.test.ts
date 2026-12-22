// On Stripe accounts in memory: the catalog written once, then up to date;
// a user who subscribes, buys gems and spends them, each payment reaching
// the application as Stripe's signed events.
import { asUser, runJobs, testApplication } from '@ultimabase/testing'
import { stripe } from '@ultimabase/stripe'
import { fakeStripe, postEvent, thinEvent } from '@ultimabase/stripe/testing'
import { asMaster } from 'ultimabase'
import { expect, it, vi } from 'vitest'
import { Balance, Purchase, Subscription, User, mails } from './models.ts'
import {
	account as accountPage,
	boost,
	buyGems,
	cancelPage,
	endSubscriptions,
	paid,
	plansPage,
	subscribe,
	welcome,
} from './shop.ts'
import { deployCatalog } from './stripe.ts'

//#region keys
// The application's account: it reads the keys when `app.ts` loads.
const account = fakeStripe()
vi.stubEnv('STRIPE_SECRET_KEY', account.secret)
vi.stubEnv('STRIPE_WEBHOOK_SECRET', account.webhookSecret)
// In development, with a test key, the plugin brings the account to the
// catalog at start.
vi.stubEnv('NODE_ENV', 'development')
const { app } = await import('./app.ts')
//#endregion

const test = testApplication(app)

it('writes the catalog to Stripe, then finds it up to date', async () => {
	const printed: string[] = []
	vi.spyOn(process.stdout, 'write').mockImplementation((line) => {
		printed.push(String(line))
		return true
	})
	//#region fake
	// A Stripe account in memory: its key reaches it, and no test reaches Stripe.
	const empty = fakeStripe()
	await deployCatalog(empty.secret, false)
	const prices = [...empty.prices.values()].map(
		({ lookupKey, amount }) => `${String(lookupKey)}: ${String(amount)}`,
	)
	expect(prices).toEqual([
		'pro.monthly: 990',
		'pro.quarterly: 2700',
		'pro.yearly: 9900',
		'gems500: 499',
	])
	//#endregion
	expect(printed.join('')).toContain(
		'create the price pro.quarterly: 27.00 EUR every 3 months',
	)
	printed.length = 0
	await deployCatalog(empty.secret, true)
	expect(printed).toEqual(['Stripe catalog (test mode): up to date.\n'])
})

it('sells a subscription and gems, then spends the gems', async () => {
	const ada = await User.create(
		{ data: { email: 'ada@example.com' } },
		asMaster,
	)
	//#region pay
	// The test pays on Checkout; Stripe's signed events reach the webhook,
	// and their jobs write the subscription.
	account.pay(await subscribe(ada))
	await account.deliver(test.url)
	await runJobs()
	expect(await Subscription.findMany({}, asMaster)).toMatchObject([
		{ product: 'pro', price: 'monthly', status: 'active' },
	])
	//#endregion
	expect(await cancelPage(ada)).toMatch(/^https:\/\/billing\.stripe\.test\//)
	expect(await plansPage(ada)).toMatch(/^https:\/\/billing\.stripe\.test\//)
	//#region spend
	// Back on the success page before the webhook: the gems are there, 100
	// of the paid month and 500 of the pack.
	const checkout = await buyGems(ada)
	account.pay(checkout)
	await paid(checkout.split('/').at(-1) ?? '', ada)
	await boost(ada)
	const gems = await Balance.findFirst({}, asMaster)
	expect(gems).toMatchObject({ credit: 'blueGems', amount: 500 })
	//#endregion
	for (const _ of [1, 2, 3, 4, 5]) await boost(ada)
	await expect(boost(ada)).rejects.toMatchObject({
		code: 'NOT_ENOUGH_CREDITS',
		details: { credit: 'blueGems', balance: 0, needed: 100 },
	})
	// The events that come after change nothing.
	await account.deliver(test.url)
	await runJobs()
	expect(await Balance.findFirst({}, asMaster)).toMatchObject({ amount: 0 })
})

it('sells gems in the currency of each user', async () => {
	const ada = await User.create(
		{ data: { email: 'ada@example.com' } },
		asMaster,
	)
	//#region currency
	// Stripe shows pounds to a payer in Britain, or the shop asks for them.
	account.pay(await buyGems(ada), { currency: 'gbp' })
	account.pay(await buyGems(ada, 'gbp'))
	await account.deliver(test.url)
	await runJobs()
	const inPounds = { amount: 4_49, currency: 'gbp' }
	const purchases = await Purchase.findMany({}, asMaster)
	expect(purchases).toMatchObject([inPounds, inPounds])
	//#endregion
	//#region window
	// The shop's prices in pounds: Pro has none, so it shows its euros.
	const shown = stripe.catalog('gbp')
	expect(shown.purchases).toMatchObject([{ amount: 4_49, currency: 'gbp' }])
	const monthly = shown.subscriptions[0]?.prices[0]
	expect(monthly).toMatchObject({ amount: 9_90, currency: 'eur' })
	//#endregion
})

it('grants gems, and shows each user their plan and moves', async () => {
	const ada = await User.create(
		{ data: { email: 'ada@example.com' } },
		asMaster,
	)
	const bob = await User.create(
		{ data: { email: 'bob@example.com' } },
		asMaster,
	)
	await welcome(ada)
	account.pay(await subscribe(ada))
	await account.deliver(test.url)
	await runJobs()
	//#region page
	expect(await accountPage(asUser(ada))).toStrictEqual({
		plans: ['9.90 EUR every month: active'],
		moves: ['100 subscription', '50 welcome'],
	})
	// Bob reads none of Ada's rows.
	expect(await accountPage(asUser(bob))).toStrictEqual({
		plans: [],
		moves: [],
	})
	//#endregion
})

it('mails a user whose subscription ended', async () => {
	const ada = await User.create(
		{ data: { email: 'ada@example.com' } },
		asMaster,
	)
	const id = account.pay(await subscribe(ada))
	await account.deliver(test.url)
	await runJobs()
	//#region react
	// Stripe ends the subscription; its event's job writes the row, and the
	// hook runs once the write commits.
	account.update(id, { status: 'canceled', canceledAt: new Date() })
	await account.deliver(test.url)
	await runJobs()
	expect(mails).toStrictEqual([
		{ to: 'ada@example.com', text: 'Your pro ended.' },
	])
	//#endregion
})

it('ends a subscription with the period paid', async () => {
	const ada = await User.create(
		{ data: { email: 'ada@example.com' } },
		asMaster,
	)
	const id = account.pay(await subscribe(ada))
	await account.deliver(test.url)
	await runJobs()
	//#region cancel
	await endSubscriptions(ada)
	// The row says when it ends at once, before Stripe's event: at the end
	// of the month paid.
	const end = account.subscriptions.get(id)?.currentPeriodEnd
	expect(await Subscription.findMany({}, asMaster)).toMatchObject([
		{ status: 'active', cancelAt: end },
	])
	//#endregion
})

it('refuses an event Stripe did not sign', async () => {
	//#region event
	// An event of the test's own, signed with another secret.
	const event = thinEvent({
		type: 'customer.updated',
		object: { id: 'cus_1', type: 'customer' },
	})
	const response = await postEvent(test.url, event, { secret: 'whsec_other' })
	expect(response.status).toBe(401)
	//#endregion
})
