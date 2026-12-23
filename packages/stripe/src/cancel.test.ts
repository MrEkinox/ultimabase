// The server ends a payer's subscriptions at their period's end, as a ban
// does (D-415): the rows say so at once, and the webhook agrees.
import { runJobs } from '@ultimabase/testing'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { stripe } from './index.ts'
import {
	billingApp,
	billingTest,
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

/** Subscribes `payer` to Pro monthly, or Team; gives its Stripe id. */
async function subscribed(
	payer: { readonly id: string },
	product: typeof pro | typeof team = pro,
): Promise<string> {
	const url =
		product === pro
			? await stripe.checkout({ payer, product, price: 'monthly', ...urls })
			: await stripe.checkout({ payer, product: team, ...urls })
	const id = fake.pay(url)
	await fake.deliver(test.url)
	await runJobs()
	return id
}

const rowOf = async (stripeId: string) =>
	Subscription.findUnique({ where: { stripeId } }, M)
const periodEnd = (stripeId: string) =>
	fake.subscriptions.get(stripeId)?.currentPeriodEnd

describe('stripe.cancelAtPeriodEnd', () => {
	it('ends each live subscription at its period’s end, written at once', async () => {
		const ada = await signUp()
		const first = await subscribed(ada)
		const second = await subscribed(ada, team)
		await stripe.cancelAtPeriodEnd(ada)
		// Before any webhook, the rows already say when they end.
		for (const id of [first, second]) {
			expect(fake.subscriptions.get(id)?.cancelAt).toEqual(periodEnd(id))
			expect(await rowOf(id)).toMatchObject({
				status: 'active',
				cancelAt: periodEnd(id),
			})
		}
		await fake.deliver(test.url)
		await runJobs()
		expect(await rowOf(first)).toMatchObject({ cancelAt: periodEnd(first) })
	})

	it('leaves a subscription already ending as it is', async () => {
		const ada = await signUp()
		const id = await subscribed(ada)
		// The payer chose an earlier end on the portal.
		const soon = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000)
		fake.update(id, { cancelAt: soon })
		await stripe.cancelAtPeriodEnd(ada)
		expect(fake.subscriptions.get(id)?.cancelAt).toEqual(soon)
		await fake.deliver(test.url)
		await runJobs()
		expect(await rowOf(id)).toMatchObject({ cancelAt: soon })
	})

	it('ends sooner a subscription ending after its period', async () => {
		const ada = await signUp()
		const id = await subscribed(ada)
		// A commitment of a year, set in the Dashboard.
		const far = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000)
		fake.update(id, { cancelAt: far })
		await stripe.cancelAtPeriodEnd(ada)
		expect(fake.subscriptions.get(id)?.cancelAt).toEqual(periodEnd(id))
		await fake.deliver(test.url)
		await runJobs()
	})

	it('leaves a canceled subscription as it is', async () => {
		const ada = await signUp()
		const id = await subscribed(ada)
		fake.update(id, { status: 'canceled' })
		await stripe.cancelAtPeriodEnd(ada)
		expect(fake.subscriptions.get(id)?.cancelAt).toBeNull()
	})

	it('ends only the subscription named, of the payer’s', async () => {
		const ada = await signUp()
		const first = await subscribed(ada)
		const second = await subscribed(ada, team)
		const named = await rowOf(second)
		await stripe.cancelAtPeriodEnd(ada, { subscription: named?.id ?? '' })
		expect(fake.subscriptions.get(first)?.cancelAt).toBeNull()
		expect(fake.subscriptions.get(second)?.cancelAt).toEqual(periodEnd(second))
		const bob = await signUp('bob@example.com')
		await expect(
			stripe.cancelAtPeriodEnd(bob, { subscription: named?.id ?? '' }),
		).rejects.toMatchObject({
			code: 'NOT_FOUND',
			message: 'No Subscription of the payer matches subscription.',
		})
	})

	it('passes for a payer with no subscription, and refuses an unknown payer', async () => {
		const ada = await signUp()
		await expect(stripe.cancelAtPeriodEnd(ada)).resolves.toBeUndefined()
		// A customer at Stripe, from a Checkout never paid.
		await stripe.checkout({ payer: ada, product: team, ...urls })
		await expect(stripe.cancelAtPeriodEnd(ada)).resolves.toBeUndefined()
		await expect(
			stripe.cancelAtPeriodEnd({ id: 'nobody' }),
		).rejects.toMatchObject({ code: 'NOT_FOUND' })
	})
})
