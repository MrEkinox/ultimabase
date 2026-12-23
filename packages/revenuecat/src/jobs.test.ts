// The plugin's jobs (D-460 point 6, D-461 point 7): the hourly scan syncs
// a period that ended without its event, closes a deleted payer's
// customer, and keeps the events' table short; the daily job audits.
import { asUser, runJobs, testApplication } from '@ultimabase/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { revenueCat } from './calls.ts'
import { eventJob } from './jobs.ts'
import { RevenueCatCustomer, RevenueCatEvent } from './models.ts'
import { clientOf } from './running.ts'
import {
	Balance,
	CreditHistory,
	M,
	revenueCatApp,
	subscription,
	Subscriptions,
	User,
} from './test/app.ts'

// Not `revenueCatTest`: the audit's test breaks the ledger on purpose.
const { app, fake, lines } = revenueCatApp()
testApplication(app)

const minute = 60 * 1000
const hour = 60 * minute
const day = 24 * hour
let started = 0
beforeEach(() => {
	started = Date.now()
})
afterEach(() => {
	vi.useRealTimers()
	lines.length = 0
})
/** Moves the clock to `time` after the test began, and runs the jobs due. */
async function at(time: number) {
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(started + time)
	await runJobs()
}
const row = async () => (await Subscriptions.findMany({}, M))[0]
const logged = (level: string) =>
	lines
		.filter((line) => line.level === level)
		.map(({ message, details }) => ({ message, details }))

/** A payer with the subscriptions `changes` describe, synced. */
async function subscribed(
	email: string,
	...changes: Parameters<typeof subscription>[2][]
) {
	const payer = await User.create({ data: { email } }, M)
	for (const [n, change] of changes.entries()) {
		fake.customer(payer.id).subscriptions.push(
			subscription(payer.id, 'pro_month', {
				id: `${email}_${String(n)}`,
				...change,
			}),
		)
	}
	await revenueCat.sync(payer)
	return payer
}

describe('the hourly scan', () => {
	it('syncs a period that ended an hour ago without its event', async () => {
		const ada = await subscribed('ada@example.com', {
			current_period_ends_at: started + 2 * hour,
		})
		const [held] = fake.customer(ada.id).subscriptions
		if (held === undefined) throw new Error('No subscription.')
		const renewed = started + 2 * hour + 30 * day
		fake.customer(ada.id).subscriptions[0] = {
			...held,
			current_period_ends_at: renewed,
		}
		// Its period ended less than an hour ago: not yet.
		await at(2 * hour + 30 * minute)
		expect(
			(await Subscriptions.findMany({}, M))[0]?.currentPeriodEnd,
		).not.toEqual(new Date(renewed))
		// It ran at 2h30: due again at 3h30.
		await at(3 * hour + 31 * minute)
		expect((await Subscriptions.findMany({}, M))[0]?.currentPeriodEnd).toEqual(
			new Date(renewed),
		)
		expect(await RevenueCatCustomer.findMany({}, M)).toMatchObject([
			{ renewsAt: new Date(renewed) },
		])
	})

	it('reads a subscription in billing retry again, which may recover', async () => {
		const ada = await subscribed('ada@example.com', {
			store: 'play_store',
			status: 'in_billing_retry',
			gives_access: false,
		})
		const [held] = fake.customer(ada.id).subscriptions
		if (held === undefined) throw new Error('No subscription.')
		expect(await row()).toMatchObject({ givesAccess: false })
		fake.customer(ada.id).subscriptions[0] = {
			...held,
			status: 'active',
			gives_access: true,
		}
		await at(40 * day)
		expect(await row()).toMatchObject({ givesAccess: true, status: 'active' })
	})

	it('syncs again a payer whose last sync wrote nothing', async () => {
		const ada = await subscribed('ada@example.com', {})
		fake
			.customer(ada.id)
			.subscriptions.push(
				subscription(ada.id, 'pro_year', { id: 'bought_while_down' }),
			)
		const client = clientOf('test')
		vi.spyOn(client, 'subscriptions').mockRejectedValueOnce(new Error('Down'))
		await expect(revenueCat.sync(ada)).rejects.toThrow('Down')
		expect(await Subscriptions.count({}, M)).toBe(1)
		await at(61 * minute)
		expect(await Subscriptions.count({}, M)).toBe(2)
		const reads = () =>
			fake.calls.filter(({ path }) => path.endsWith('/subscriptions')).length
		const before = reads()
		await at(122 * minute)
		expect(reads()).toBe(before)
	})

	it('enqueues the events still waiting, and deletes the old ones', async () => {
		const ada = await subscribed('ada@example.com', {})
		const customers = JSON.stringify([ada.id])
		const old = new Date(started - 8 * day)
		await RevenueCatEvent.createMany(
			{
				data: [
					{ revenueCatId: 'waiting', type: 'RENEWAL', customers },
					{ revenueCatId: 'old', type: 'RENEWAL', customers, processedAt: old },
					{ revenueCatId: 'odd', type: 'RENEWAL', customers: '{}' },
				],
			},
			M,
		)
		await at(hour + minute)
		expect(
			(
				await RevenueCatEvent.findMany({ orderBy: { revenueCatId: 'asc' } }, M)
			).map(({ revenueCatId, processedAt }) => ({
				revenueCatId,
				processed: processedAt !== null,
			})),
		).toStrictEqual([
			{ revenueCatId: 'odd', processed: true },
			{ revenueCatId: 'waiting', processed: true },
		])
	})

	it('enqueues a backlog longer than a page', async () => {
		const data = Array.from({ length: 501 }, (_, index) => ({
			revenueCatId: `waiting_${String(index)}`,
			type: 'RENEWAL',
			customers: '[]',
		}))
		await RevenueCatEvent.createMany({ data }, M)
		await at(hour + minute)
		expect(
			await RevenueCatEvent.count({ where: { processedAt: null } }, M),
		).toBe(0)
		// 501 jobs, one after the other: slow on a busy machine.
	}, 30_000)
})

describe("an event's job", () => {
	it('reads the payer again after a period its event ended early', async () => {
		// As the sandbox did: the expiration 30 seconds before the end, while
		// the API still gives access.
		const end = started + 30_000
		const ada = await subscribed('ada@example.com', {
			status: 'trialing',
			current_period_ends_at: end,
		})
		const customers = JSON.stringify([ada.id])
		const data = { revenueCatId: 'early', type: 'EXPIRATION', customers }
		const { id } = await RevenueCatEvent.create({ data }, M)
		await eventJob.enqueue({ event: id })
		await runJobs()
		const [held] = fake.customer(ada.id).subscriptions
		if (held === undefined) throw new Error('No subscription.')
		fake.customer(ada.id).subscriptions[0] = {
			...held,
			status: 'in_billing_retry',
			gives_access: false,
		}
		await at(minute)
		expect(await row()).toMatchObject({ status: 'trialing' })
		await at(2 * minute)
		expect(await row()).toMatchObject({
			status: 'in_billing_retry',
			givesAccess: false,
		})
		// Read once more, not on and on.
		const { length } = fake.calls
		await at(30 * minute)
		expect(fake.calls).toHaveLength(length)
	})

	it('runs an event once, though enqueued again', async () => {
		const ada = await subscribed('ada@example.com', {})
		const data = {
			revenueCatId: 'done',
			type: 'RENEWAL',
			customers: JSON.stringify([ada.id]),
			processedAt: new Date(),
		}
		const done = await RevenueCatEvent.create({ data }, M)
		const before = fake.calls.length
		await eventJob.enqueue({ event: done.id })
		await runJobs()
		expect(fake.calls.slice(before)).toStrictEqual([])
	})
})

describe("a deleted payer's customer", () => {
	it('is closed: what RevenueCat cancels is canceled, the rest warned', async () => {
		const ada = await subscribed(
			'ada@example.com',
			{ store: 'rc_billing' },
			{ store: 'app_store' },
			{ store: 'play_store', auto_renewal_status: 'will_not_renew' },
			{ store: 'play_store', auto_renewal_status: 'will_change_product' },
		)
		const subscriptions = fake.customer(ada.id).subscriptions
		await User.delete({ where: { id: ada.id } }, { as: asUser(ada) })
		await runJobs()
		expect(subscriptions.map((one) => one.auto_renewal_status)).toStrictEqual([
			'will_not_renew',
			'will_renew',
			'will_not_renew',
			'will_not_renew',
		])
		expect(logged('warn')).toStrictEqual([
			{
				message:
					'A deleted payer keeps a subscription its store bills: only the payer can cancel it.',
				details: { subscription: 'ada@example.com_1', store: 'app_store' },
			},
		])
		expect(fake.customers.has(ada.id)).toBe(false)
		expect(await RevenueCatCustomer.count({}, M)).toBe(0)
	})

	it('is closed by the scan when its payer left no billing row', async () => {
		const ada = await subscribed('ada@example.com', {})
		await Subscriptions.deleteMany({}, M)
		await runJobs()
		// Master deleted the row alone: the payer keeps its customer.
		expect(fake.customers.has(ada.id)).toBe(true)
		await User.delete({ where: { id: ada.id } }, M)
		await at(hour + minute)
		expect(fake.customers.has(ada.id)).toBe(false)
		expect(await RevenueCatCustomer.count({}, M)).toBe(0)
	})

	it("refuses a row's delete by another caller while its payer stays", async () => {
		const ada = await subscribed('ada@example.com', {})
		await expect(
			Subscriptions.deleteMany({}, { as: asUser(ada) }),
		).rejects.toMatchObject({ code: 'ACCESS_DENIED' })
		expect(await Subscriptions.count({}, M)).toBe(1)
		expect(logged('warn')).toMatchObject([
			{
				message: 'Subscription delete refused.',
				details: { model: 'Subscription', callerId: ada.id },
			},
		])
	})
})

describe('the daily audit', () => {
	it('logs a balance off its history, and a product the catalog lacks', async () => {
		const ada = await User.create({ data: { email: 'ada@example.com' } }, M)
		await revenueCat.grant(
			ada,
			{ credit: 'gems', amount: 5 },
			{ reason: 'gift' },
		)
		await Balance.updateMany({ data: { amount: 4 } }, M)
		fake.products.push({
			id: 'prod_new',
			store_identifier: 'gems_new',
			type: 'consumable',
			state: 'active',
		})
		await at(day + minute)
		const unknown = 'A RevenueCat product is active and not in the catalog.'
		expect(logged('error')).toStrictEqual([
			{
				message: 'A balance is not the sum of its history.',
				details: { owner: ada.id, credit: 'gems', balance: 4, history: 5 },
			},
			...['gems_new', 'gems_old'].map((product) => ({
				message: unknown,
				details: { product },
			})),
		])
		await CreditHistory.deleteMany({}, M)
		await Balance.deleteMany({}, M)
		fake.products.pop()
	})
})
