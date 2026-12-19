// @ultimabase/revenuecat/sandbox (D-463 point 4) on the fake project: the
// payers' App User IDs and Web Billing links, the catalog compared, each
// event posted once to the application's webhook, and the run's cleanup.
import { describe, expect, it } from 'vitest'
import { RevenueCatEvent } from './models.ts'
import { defineProduct } from './product.ts'
import { revenueCatSandbox } from './sandbox.ts'
import {
	event,
	gemPack,
	M,
	pro,
	revenueCatApp,
	revenueCatTest,
} from './test/app.ts'

const { app, fake, lines } = revenueCatApp()
const test = revenueCatTest(app, lines)
const purchaseLink = 'https://pay.rev.cat/sandbox/link'
const sandboxOf = (options: object = {}) =>
	revenueCatSandbox({
		projectId: fake.projectId,
		secret: fake.secret,
		webhook: fake.webhookSecret,
		purchaseLink,
		...options,
	})

describe('revenueCatSandbox', () => {
	it("names a payer's App User ID, and its Web Billing link", () => {
		const sandbox = sandboxOf()
		expect(sandbox.customer({ id: 'ada' })).toBe('ada')
		expect(sandbox.purchaseUrl({ id: 'a b' })).toBe(`${purchaseLink}/a%20b`)
		expect(
			sandboxOf({ purchaseLink: `${purchaseLink}/` }).purchaseUrl({
				id: 'ada',
			}),
		).toBe(`${purchaseLink}/ada`)
		expect(() =>
			sandboxOf({ purchaseLink: undefined }).purchaseUrl({ id: 'ada' }),
		).toThrow(
			"revenueCatSandbox: purchaseLink is a Web Purchase Link's sandbox address.",
		)
		expect(() => sandbox.customer({ id: '' })).toThrow(
			'revenueCatSandbox: a payer has an id.',
		)
	})

	it('refuses an unset secret, and options it does not take', () => {
		expect(() => sandboxOf({ secret: undefined })).toThrow(
			"revenueCatSandbox: secret is the project's secret key, sk_…: set it in the environment that runs these tests.",
		)
		expect(() => sandboxOf({ projectId: '' })).toThrow(
			"revenueCatSandbox: projectId is the project's id, proj….",
		)
		expect(() => sandboxOf({ webhook: '' })).toThrow(
			"revenueCatSandbox: webhook is the webhook secret of the application's revenueCatPlugin.",
		)
		expect(() => sandboxOf({ key: 'sk_x' })).toThrow(
			/^revenueCatSandbox takes no key\.$/u,
		)
	})

	it('expects the catalog the project sells', async () => {
		const { expectCatalog } = sandboxOf()
		// The project still sells gems_old.
		await expect(expectCatalog([pro, gemPack])).rejects.toThrow(
			'The sandbox differs from the catalog: {"unknown":["gems_old"],"missing":[]}.',
		)
		const old = defineProduct({ key: 'old', ids: ['gems_old'] })
		await expect(expectCatalog([pro, gemPack, old])).resolves.toBeUndefined()
	})

	it('posts each event of its customers once, in order, then cleans up', async () => {
		const { customer, purchaseUrl, deliver, cleanup } = sandboxOf()
		const ada = customer({ id: 'ada' })
		// A payer sent to Web Billing is a customer of the test too.
		purchaseUrl({ id: 'eve' })
		fake.customer('eve')
		const events = fake.customer(ada).events
		events.push(
			event(ada, 'INITIAL_PURCHASE'),
			event(ada, 'RENEWAL', { environment: 'SANDBOX' }),
		)
		await deliver(test.url)
		events.push(event(ada, 'CANCELLATION', { environment: 'SANDBOX' }))
		await deliver(test.url)
		const stored = await RevenueCatEvent.findMany({ orderBy: { id: 'asc' } }, M)
		expect(
			stored.map(({ revenueCatId, type }) => ({ revenueCatId, type })),
		).toStrictEqual(events.map(({ id, type }) => ({ revenueCatId: id, type })))
		expect(stored.every(({ processedAt }) => processedAt !== null)).toBe(true)
		await cleanup()
		expect([fake.customers.has(ada), fake.customers.has('eve')]).toStrictEqual([
			false,
			false,
		])
	})

	it('throws when the webhook refuses an event', async () => {
		const { customer, deliver } = sandboxOf({ webhook: 'another-secret' })
		const bob = customer({ id: 'bob' })
		fake.customer(bob).events.push(event(bob, 'RENEWAL'))
		await expect(deliver(test.url)).rejects.toThrow(
			'The webhook answered 401 to RENEWAL.',
		)
	})
})
