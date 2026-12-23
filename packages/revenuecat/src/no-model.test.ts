// An application whose deploy lacks its billing models (D-487): no payer can
// be read, so no customer passes for a deleted payer's.
import { runJobs, testApplication } from '@ultimabase/testing'
import { afterEach, expect, it, vi } from 'vitest'
import { closeJob } from './jobs.ts'
import { RevenueCatCustomer } from './models.ts'
import { M, revenueCatApp, subscription, User } from './test/app.ts'

const { app, fake, lines } = revenueCatApp({ products: [] }, [])
testApplication(app)
afterEach(() => {
	vi.useRealTimers()
	lines.length = 0
})

/** A payer the deploy before synced, with a live subscription. */
async function left() {
	const ada = await User.create({ data: { email: 'ada@example.com' } }, M)
	await RevenueCatCustomer.create({ data: { payer: ada.id } }, M)
	const held = subscription(ada.id, 'pro_month', { store: 'rc_billing' })
	fake.customer(ada.id).subscriptions.push(held)
	return ada
}
/** That customer, untouched at RevenueCat and in the database. */
async function untouched(payer: string) {
	expect(fake.customers.get(payer)?.subscriptions).toMatchObject([
		{ status: 'active', auto_renewal_status: 'will_renew' },
	])
	expect(await RevenueCatCustomer.count({}, M)).toBe(1)
}

it('scans no customer', async () => {
	const ada = await left()
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(Date.now() + 61 * 60 * 1000)
	await runJobs()
	await untouched(ada.id)
	expect(lines).toStrictEqual([])
})

it('closes no customer a job enqueued before names, and warns', async () => {
	const ada = await left()
	await closeJob.enqueue({ payer: ada.id })
	await runJobs()
	await untouched(ada.id)
	expect(lines).toMatchObject([
		{
			level: 'warn',
			message: 'No billing model names this payer model.',
			details: { payer: ada.id },
		},
	])
})
