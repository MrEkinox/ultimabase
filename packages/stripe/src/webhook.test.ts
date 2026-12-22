// The webhook (D-371 point 4) and the jobs behind it: an event is verified
// on its raw body, stored once and answered at once; its job, the hourly
// reconciliation and a payer's delete keep the rows in step with Stripe.
import { asUser, runJobs } from '@ultimabase/testing'
import {
	afterEach,
	beforeAll,
	describe,
	expect,
	expectTypeOf,
	it,
	onTestFinished,
	vi,
} from 'vitest'
import { gatewayOf } from './accounts.ts'
import { stripe } from './index.ts'
import { M as master, StripeCustomer, StripeEvent } from './models.ts'
import {
	billingTest,
	Balance,
	billingApp,
	gemPack,
	M,
	Purchase,
	Subscription,
	team,
	urls,
	User,
} from './test/billing-app.ts'
import { postEvent, thinEvent } from './testing.ts'

beforeAll(() => {
	vi.stubEnv('NODE_ENV', 'development')
})
afterEach(() => {
	vi.useRealTimers()
})

const { app, fake, lines } = billingApp()
const test = billingTest(app)

/** Once `count` stored events are processed. */
const processed = (count: number) =>
	vi.waitFor(async () => {
		const where = { processedAt: { not: null } }
		expect(await StripeEvent.count({ where }, master)).toBe(count)
	})
const signUp = () => User.create({ data: { email: 'ada@example.com' } }, M)
const delivered = async () => {
	await fake.deliver(test.url)
	await runJobs()
}
/** A subscribed payer, and its customer's id at Stripe. */
async function subscribed() {
	const ada = await signUp()
	const url = await stripe.checkout({ payer: ada, product: team, ...urls })
	const subscription = fake.pay(url)
	await delivered()
	const customer = fake.subscriptions.get(subscription)?.customerId ?? ''
	return { ada, subscription, customer }
}
const post = (payload: string, secret = fake.webhookSecret) =>
	postEvent(test.url, payload, { secret })
const event = (id: string, livemode = false) =>
	thinEvent({
		id,
		type: 'customer.subscription.updated',
		object: { id: 'sub_unknown', type: 'subscription' },
		livemode,
	})

describe('the webhook', () => {
	it('stores an event once, however often Stripe sends it', async () => {
		const payload = event('evt_twice')
		for (const _ of [1, 2]) {
			const response = await post(payload)
			expect(response.status).toBe(200)
			expect(await response.json()).toStrictEqual({ received: true })
		}
		expect(await StripeEvent.findMany({}, master)).toMatchObject([
			{
				stripeId: 'evt_twice',
				type: 'customer.subscription.updated',
				objectType: 'subscription',
				objectId: 'sub_unknown',
			},
		])
		await runJobs()
		const [stored] = await StripeEvent.findMany({}, master)
		expect(stored?.processedAt).toBeInstanceOf(Date)
	})

	it('refuses an event signed with another secret, or not signed', async () => {
		const forged = await post(event('evt_forged'), 'whsec_other')
		expect(forged.status).toBe(401)
		expect(await forged.json()).toMatchObject({ code: 'UNAUTHENTICATED' })
		const unsigned = await fetch(`${test.url}/webhooks/stripe`, {
			method: 'POST',
			body: event('evt_unsigned'),
		})
		expect(unsigned.status).toBe(401)
		expect(await StripeEvent.count({}, master)).toBe(0)
	})

	it('drops an event of the other mode', async () => {
		const response = await post(event('evt_live', true))
		expect(await response.json()).toStrictEqual({ received: false })
		expect(await StripeEvent.count({}, master)).toBe(0)
		expect(lines).toContainEqual({
			level: 'warn',
			message: 'A Stripe event of the other mode was dropped.',
			details: { event: 'evt_live', livemode: true },
		})
	})

	it('fails a test whose application refuses the fake’s events', async () => {
		const { subscription } = await subscribed()
		fake.update(subscription, {})
		await expect(fake.deliver(test.url, '/elsewhere')).rejects.toThrow(
			'The webhook answered 404.',
		)
	})

	it('merges the syncs of events that arrive during one', async () => {
		const ada = await signUp()
		const url = await stripe.checkout({ payer: ada, product: team, ...urls })
		fake.pay(url)
		// The first event's sync reads Stripe while the next two arrive, one
		// after the other: two at once may each add a run (D-365 point 6).
		const gateway = gatewayOf(fake.secret)
		const { promise: reading, resolve: begin } = Promise.withResolvers<void>()
		const customerOf = gateway.customerOf.bind(gateway)
		let events = 0
		const ofSpy = vi
			.spyOn(gateway, 'customerOf')
			.mockImplementation(async (type, id) => {
				const turn = events++
				if (turn > 0) await reading.then(() => processed(turn))
				return customerOf(type, id)
			})
		const read = gateway.readCustomer.bind(gateway)
		let syncs = 0
		const readSpy = vi
			.spyOn(gateway, 'readCustomer')
			.mockImplementation(async (id, what) => {
				if (syncs++ === 0) {
					begin()
					await processed(3)
				}
				return read(id, what)
			})
		onTestFinished(() => {
			ofSpy.mockRestore()
			readSpy.mockRestore()
		})
		await fake.deliver(test.url)
		expect(await StripeEvent.count({}, master)).toBe(3)
		await runJobs()
		// One sync for the first event, one for the two that came during it.
		const [customer] = await StripeCustomer.findMany({}, master)
		expect(customer).toMatchObject({ syncsBegun: 2, syncWritten: 2 })
		expect(await Subscription.findMany({}, M)).toMatchObject([
			{ status: 'active' },
		])
	})

	it('marks an event about no object processed', async () => {
		const body: unknown = JSON.parse(
			thinEvent({ type: 'account.updated', object: { id: '', type: '' } }),
		)
		const payload = JSON.stringify({ ...Object(body), related_object: null })
		expect((await post(payload)).status).toBe(200)
		await runJobs()
		const [stored] = await StripeEvent.findMany({}, master)
		expect(stored).toMatchObject({ objectType: '', objectId: '' })
		expect(stored?.processedAt).toBeInstanceOf(Date)
	})
})

describe('a payer’s delete', () => {
	it('closes its customer at Stripe, which ends its subscriptions', async () => {
		const { ada, subscription, customer } = await subscribed()
		await User.delete({ where: { id: ada.id } }, M)
		await runJobs()
		expect(fake.customers.get(customer)?.deleted).toBe(true)
		expect(fake.subscriptions.get(subscription)?.status).toBe('canceled')
		expect(await StripeCustomer.count({}, master)).toBe(0)
		await delivered()
	})

	it('removes the billing rows when the payer deletes itself', async () => {
		const { ada, subscription, customer } = await subscribed()
		await User.delete({ where: { id: ada.id } }, { as: asUser(ada) })
		expect(await Subscription.count({}, M)).toBe(0)
		await runJobs()
		expect(fake.customers.get(customer)?.deleted).toBe(true)
		expect(fake.subscriptions.get(subscription)?.status).toBe('canceled')
	})

	it('leaves the customer of a payer still there', async () => {
		const { ada, customer } = await subscribed()
		const where = { payer: { is: { id: ada.id } } }
		await Subscription.deleteMany({ where }, M)
		await runJobs()
		expect(fake.customers.get(customer)?.deleted).toBe(false)
		expect(await StripeCustomer.count({}, master)).toBe(1)
	})
})

describe('the hourly reconciliation', () => {
	const hour = 60 * 60 * 1000

	it('closes the customer of a payer deleted with no billing row', async () => {
		const ada = await signUp()
		const url = await stripe.checkout({ payer: ada, product: team, ...urls })
		const customer = fake.checkouts.get(url.split('/').at(-1) ?? '')?.customerId
		await User.delete({ where: { id: ada.id } }, M)
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(Date.now() + hour)
		await runJobs()
		expect(fake.customers.get(customer ?? '')?.deleted).toBe(true)
		expect(await StripeCustomer.count({}, master)).toBe(0)
	})

	it('writes what a lost webhook missed, once the period ends', async () => {
		const { subscription } = await subscribed()
		const held = fake.subscriptions.get(subscription)
		if (held === undefined) throw new Error('No subscription.')
		// Changed at Stripe, its event lost.
		fake.subscriptions.set(subscription, { ...held, status: 'past_due' })
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(held.currentPeriodEnd.getTime() + hour)
		await runJobs()
		expect(await Subscription.findMany({}, M)).toMatchObject([
			{ status: 'past_due' },
		])
	})

	it('syncs a customer whose events were lost, once', async () => {
		const { subscription } = await subscribed()
		// Changed at Stripe, its event lost.
		fake.update(subscription, { status: 'past_due' })
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(Date.now() + hour)
		await runJobs()
		expect(await Subscription.findMany({}, M)).toMatchObject([
			{ status: 'past_due' },
		])
		const [synced] = await StripeCustomer.findMany({}, master)
		vi.setSystemTime(Date.now() + hour)
		await runJobs()
		const [after] = await StripeCustomer.findMany({}, master)
		expect(after?.syncsBegun).toBe(synced?.syncsBegun)
	})

	it('forgets the end of a trial once it passed', async () => {
		const { subscription } = await subscribed()
		const day = 24 * hour
		const currentPeriodEnd = new Date(Date.now() + 30 * day)
		const trialEnd = new Date(Date.now() - 5 * day)
		fake.update(subscription, { currentPeriodEnd, trialEnd })
		await delivered()
		// A date passed would make every hourly scan sync the customer again.
		expect(await StripeCustomer.findMany({}, master)).toMatchObject([
			{ renewsAt: currentPeriodEnd },
		])
		const cancelAt = new Date(Date.now() + 2 * day)
		fake.update(subscription, { cancelAt })
		await delivered()
		expect(await StripeCustomer.findMany({}, master)).toMatchObject([
			{ renewsAt: cancelAt },
		])
	})

	it('syncs an event older than the sync by the clocks’ gap', async () => {
		const { subscription } = await subscribed()
		const now = Date.now()
		vi.useFakeTimers({ toFake: ['Date'] })
		// Stripe's clock is 30 seconds late, and the event is lost.
		vi.setSystemTime(now - 30_000)
		fake.update(subscription, { status: 'past_due' })
		vi.setSystemTime(now + hour)
		await runJobs()
		expect(await Subscription.findMany({}, M)).toMatchObject([
			{ status: 'past_due' },
		])
	})

	it('reads again the events before the last scan, listed late', async () => {
		const { subscription } = await subscribed()
		const now = Date.now()
		vi.useFakeTimers({ toFake: ['Date'] })
		for (const scan of [1, 2]) {
			vi.setSystemTime(now + scan * hour)
			await runJobs()
		}
		// Its webhook lost, and listed only after the scan that follows it.
		vi.setSystemTime(now + 2 * hour - 5 * 60_000)
		fake.update(subscription, { status: 'past_due' })
		vi.setSystemTime(now + 3 * hour)
		await runJobs()
		expect(await Subscription.findMany({}, M)).toMatchObject([
			{ status: 'past_due' },
		])
	})

	it('reads every customer, page after page', async () => {
		// A payer model no billing model names any more keeps its rows: a
		// first page of 500 of them.
		const data = Array.from({ length: 500 }, (_, index) => ({
			model: 'Removed',
			payer: `kept-${String(index)}`,
		}))
		await StripeCustomer.createMany({ data }, master)
		// Made after, so its id sorts on the second page.
		const gone = { model: 'User', payer: 'gone' }
		await StripeCustomer.create({ data: gone }, master)
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(Date.now() + hour)
		await runJobs()
		const left = await StripeCustomer.findMany({}, master)
		expect(left).toHaveLength(500)
		expect(left.map(({ model }) => model)).not.toContain('User')
	})

	it('runs a backlog of events longer than a page', async () => {
		const data = Array.from({ length: 501 }, (_, index) => ({
			stripeId: `evt_waiting_${String(index)}`,
			type: 'account.updated',
			objectType: '',
			objectId: '',
		}))
		await StripeEvent.createMany({ data }, master)
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(Date.now() + hour)
		await runJobs()
		const where = { processedAt: null }
		expect(await StripeEvent.count({ where }, master)).toBe(0)
		// Hundreds of jobs: a loaded machine needs longer than the default.
	}, 30_000)

	it('runs the events still waiting, and forgets the old processed ones', async () => {
		const { customer } = await subscribed()
		const waiting = await StripeEvent.create(
			{
				data: {
					stripeId: 'evt_waiting',
					type: 'customer.updated',
					objectType: 'customer',
					objectId: customer,
				},
			},
			master,
		)
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(Date.now() + 91 * 24 * hour)
		await runJobs()
		const left = await StripeEvent.findMany({}, master)
		expect(left.map(({ id }) => id)).toStrictEqual([waiting.id])
		expect(left[0]?.processedAt).toBeInstanceOf(Date)
	})
})

describe('a sync', () => {
	const hand = { product: null, price: null, priceId: 'price_hand' }

	it('logs a subscription whose price is outside the catalog, and writes no row', async () => {
		const ada = await signUp()
		const url = await stripe.checkout({ payer: ada, product: team, ...urls })
		const subscription = fake.pay(url)
		fake.update(subscription, hand)
		await delivered()
		expect(await Subscription.findMany({}, M)).toStrictEqual([])
		expect(lines).toContainEqual({
			level: 'error',
			message:
				'A Stripe subscription has a price outside the catalog: its payer gets nothing.',
			details: {
				subscription,
				price: 'price_hand',
				customer: fake.subscriptions.get(subscription)?.customerId,
			},
		})
	})

	it('still ends the row of a subscription moved outside the catalog', async () => {
		const { subscription } = await subscribed()
		const canceledAt = new Date()
		fake.update(subscription, { ...hand, status: 'canceled', canceledAt })
		await delivered()
		expect(await Subscription.findMany({}, M)).toMatchObject([
			{ product: 'team', price: 'monthly', status: 'canceled', canceledAt },
		])
	})

	it('types the product and the price with the model’s enums', async () => {
		await subscribed()
		const [row] = await Subscription.findMany({}, M)
		if (row === undefined) throw new Error('No subscription.')
		expectTypeOf(row.product).toEqualTypeOf<'pro' | 'team' | 'legacy'>()
		expectTypeOf(row.scheduledPrice).toEqualTypeOf<
			'monthly' | 'yearly' | null
		>()
		const [purchase] = await Purchase.findMany({}, M)
		expectTypeOf(purchase?.product).toEqualTypeOf<'gemPack' | undefined>()
		const data = { product: 'tema' }
		await expect(
			// @ts-expect-error: a Plan is pro, team or legacy.
			Subscription.update({ where: { id: row.id }, data }, M),
		).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
	})

	it('logs a subscription whose product its enum misses, and still ends its row', async () => {
		const { subscription, customer } = await subscribed()
		const canceledAt = new Date()
		const retired = { product: 'retired', status: 'canceled', canceledAt }
		fake.update(subscription, retired)
		await delivered()
		expect(await Subscription.findMany({}, M)).toMatchObject([
			{ product: 'team', status: 'canceled', canceledAt },
		])
		expect(lines).toContainEqual({
			level: 'error',
			message:
				"A Stripe subscription has a product or price Subscription's enums miss: its payer gets nothing.",
			details: {
				subscription,
				price: fake.subscriptions.get(subscription)?.priceId,
				customer,
			},
		})
	})

	it('logs a subscription whose next price its enum misses', async () => {
		const { subscription, customer } = await subscribed()
		const before = lines.length
		const at = new Date(Date.now() + 86_400_000)
		fake.update(subscription, {
			scheduled: { product: 'team', price: 'weekly', at },
		})
		await delivered()
		expect(await Subscription.findMany({}, M)).toMatchObject([
			{ scheduledPrice: null },
		])
		expect(lines.slice(before)).toContainEqual({
			level: 'error',
			message:
				"A Stripe subscription has a product or price Subscription's enums miss: its payer gets nothing.",
			details: {
				subscription,
				price: fake.subscriptions.get(subscription)?.priceId,
				customer,
			},
		})
	})

	it('logs a payment of a product the catalog no longer holds', async () => {
		const ada = await signUp()
		const url = await stripe.checkout({ payer: ada, product: gemPack, ...urls })
		const id = fake.pay(url)
		const payment = fake.payments.get(id)
		if (payment === undefined) throw new Error('No payment.')
		fake.payments.set(id, { ...payment, product: 'retiredPack' })
		await delivered()
		expect(await Purchase.findMany({}, M)).toStrictEqual([])
		expect(lines).toContainEqual({
			level: 'error',
			message:
				'A Stripe payment has a product outside the catalog: its payer gets nothing.',
			details: {
				payment: id,
				product: 'retiredPack',
				customer: payment.customerId,
			},
		})
	})
})

describe('a billing model', () => {
	it('is written by the plugin only', async () => {
		const { ada, subscription } = await subscribed()
		const as = asUser(ada)
		await expect(
			Subscription.updateMany({ data: { status: 'active' } }, { as }),
		).rejects.toMatchObject({ code: 'ACCESS_DENIED' })
		expect(await Subscription.findMany({}, M)).toMatchObject([
			{ stripeId: subscription },
		])
		expect(lines).toContainEqual({
			level: 'warn',
			message: 'Subscription update refused.',
			details: {
				model: 'Subscription',
				operation: 'update',
				callerId: ada.id,
			},
		})
		const data = {
			owner: { connect: { id: ada.id } },
			credit: 'gems',
			amount: 9,
		}
		await expect(Balance.create({ data }, { as })).rejects.toMatchObject({
			code: 'ACCESS_DENIED',
		})
		expect(lines).toContainEqual({
			level: 'warn',
			message: 'Balance create refused.',
			details: { model: 'Balance', operation: 'create', callerId: ada.id },
		})
	})

	it('is not deleted alone by a user', async () => {
		const { ada } = await subscribed()
		const as = asUser(ada)
		await expect(Subscription.deleteMany({}, { as })).rejects.toMatchObject({
			code: 'ACCESS_DENIED',
		})
		expect(await Subscription.count({}, M)).toBe(1)
		expect(lines).toContainEqual({
			level: 'warn',
			message: 'Subscription delete refused.',
			details: {
				model: 'Subscription',
				operation: 'delete',
				callerId: ada.id,
			},
		})
	})
})
