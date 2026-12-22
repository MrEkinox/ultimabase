// The application's calls (D-461, D-465 points 9 and 10): each acts at
// RevenueCat, then syncs the payer, so its rows show the change at once.
import { describe, expect, it } from 'vitest'
import { revenueCat } from './calls.ts'
import {
	Balance,
	gems,
	M,
	revenueCatApp,
	revenueCatTest,
	subscription,
	Subscriptions,
	User,
} from './test/app.ts'

const { app, fake, lines } = revenueCatApp()
revenueCatTest(app, lines)

const user = async () => User.create({ data: { email: 'ada@example.com' } }, M)
const subscribed = async (...changes: Parameters<typeof subscription>[2][]) => {
	const ada = await user()
	const held = fake.customer(ada.id)
	for (const [at, change] of changes.entries()) {
		held.subscriptions.push(
			subscription(ada.id, 'pro_month', { id: `sub_${String(at)}`, ...change }),
		)
	}
	await revenueCat.sync(ada)
	return ada
}
const rowOf = async (revenueCatId: string) =>
	(await Subscriptions.findMany({ where: { revenueCatId } }, M))[0]

describe('revenueCat.portal', () => {
	it("gives a store's page, and a signed Web Billing or Paddle link", async () => {
		const ada = await subscribed(
			{},
			{ store: 'rc_billing', id: 'sub_web' },
			{ store: 'paddle', id: 'sub_paddle' },
		)
		const web = await rowOf('sub_web')
		const paddle = await rowOf('sub_paddle')
		const store = await rowOf('sub_0')
		expect(
			await revenueCat.portal({ payer: ada, subscription: web?.id ?? '' }),
		).toBe('https://pay.rev.cat/manage/sub_web')
		expect(
			await revenueCat.portal({ payer: ada, subscription: paddle?.id ?? '' }),
		).toBe('https://pay.rev.cat/manage/sub_paddle')
		expect(
			await revenueCat.portal({ payer: ada, subscription: store?.id ?? '' }),
		).toBe('https://apps.apple.com/account/subscriptions')
	})

	it('gives the page of a subscription in billing retry, when no other is live (D-500)', async () => {
		const retried = {
			id: 'sub_retried',
			gives_access: false,
			status: 'in_billing_retry',
			store: 'rc_billing',
		} as const
		const ada = await subscribed(retried)
		const page = 'https://pay.rev.cat/manage/sub_retried'
		expect(await revenueCat.portal({ payer: ada })).toBe(page)
		fake.customer(ada.id).subscriptions.push(
			subscription(ada.id, 'pro_month', { id: 'sub_live' }),
			subscription(ada.id, 'pro_month', {
				id: 'sub_over',
				gives_access: false,
				status: 'expired',
			}),
		)
		const store = 'https://apps.apple.com/account/subscriptions'
		expect(await revenueCat.portal({ payer: ada })).toBe(store)
		const row = await rowOf('sub_retried')
		expect(
			await revenueCat.portal({ payer: ada, subscription: row?.id ?? '' }),
		).toBe(page)
	})

	it('needs the subscription named among several, and refuses none', async () => {
		const ada = await subscribed({}, { store: 'play_store' })
		await expect(revenueCat.portal({ payer: ada })).rejects.toThrow(
			'several live subscriptions',
		)
		await expect(
			revenueCat.portal({ payer: ada, subscription: 'unknown' }),
		).rejects.toMatchObject({ code: 'NOT_FOUND' })
		const bob = await User.create({ data: { email: 'bob@example.com' } }, M)
		await expect(revenueCat.portal({ payer: bob })).rejects.toMatchObject({
			code: 'NOT_SUBSCRIBED',
		})
		await expect(
			revenueCat.portal({ payer: { id: 'gone' } }),
		).rejects.toMatchObject({ code: 'NOT_FOUND' })
	})
})

describe('revenueCat.cancelAtPeriodEnd', () => {
	it('ends a Web Billing or Play subscription at its period end', async () => {
		const ada = await subscribed(
			{ store: 'rc_billing' },
			{ store: 'play_store' },
		)
		await revenueCat.cancelAtPeriodEnd(ada)
		expect(
			(
				await Subscriptions.findMany({ orderBy: { revenueCatId: 'asc' } }, M)
			).map(({ willRenew, cancelAt }) => ({
				willRenew,
				ended: cancelAt !== null,
			})),
		).toStrictEqual([
			{ willRenew: false, ended: true },
			{ willRenew: false, ended: true },
		])
	})

	it('cancels the one named only', async () => {
		const ada = await subscribed(
			{ store: 'rc_billing' },
			{ store: 'play_store' },
		)
		const play = await rowOf('sub_1')
		await revenueCat.cancelAtPeriodEnd(ada, { subscription: play?.id ?? '' })
		expect((await rowOf('sub_0'))?.willRenew).toBe(true)
		expect((await rowOf('sub_1'))?.willRenew).toBe(false)
		// Another payer cannot name it.
		const bob = await User.create({ data: { email: 'bob@example.com' } }, M)
		await expect(
			revenueCat.cancelAtPeriodEnd(bob, { subscription: play?.id ?? '' }),
		).rejects.toMatchObject({ code: 'NOT_FOUND' })
	})

	it('refuses an App Store subscription before canceling any', async () => {
		const ada = await subscribed({ store: 'rc_billing' }, {})
		const before = fake.calls.length
		await expect(revenueCat.cancelAtPeriodEnd(ada)).rejects.toMatchObject({
			code: 'NOT_CANCELABLE',
			details: { store: 'app_store' },
		})
		const made = fake.calls.slice(before)
		expect(made.filter(({ method }) => method === 'POST')).toStrictEqual([])
	})

	it('ends one that changes product, pauses or retries its billing', async () => {
		const ada = await subscribed(
			{ store: 'rc_billing', auto_renewal_status: 'will_change_product' },
			{ store: 'play_store', auto_renewal_status: 'will_pause' },
			{
				store: 'play_store',
				status: 'in_billing_retry',
				gives_access: false,
			},
		)
		await revenueCat.cancelAtPeriodEnd(ada)
		const held = fake.customer(ada.id).subscriptions
		expect(held.map((one) => one.auto_renewal_status)).toStrictEqual([
			'will_not_renew',
			'will_not_renew',
			'will_not_renew',
		])
	})

	it('changes nothing for a payer with no renewing subscription', async () => {
		const ada = await subscribed(
			{ auto_renewal_status: 'will_not_renew' },
			{ status: 'expired', auto_renewal_status: 'will_renew' },
		)
		const before = fake.calls.length
		await revenueCat.cancelAtPeriodEnd(ada)
		expect(fake.calls.slice(before).map(({ path }) => path)).toStrictEqual([
			`/customers/${ada.id}/subscriptions`,
		])
	})
})

/** The date `hours` from now. */
const hoursOn = (hours: number) => new Date(Date.now() + hours * 3_600_000)

/** A page of a RevenueCat list, as the API writes it. */
const page = (items: readonly unknown[]) => ({
	object: 'list',
	items,
	next_page: null,
})

describe('revenueCat.grantEntitlement', () => {
	it('gives an access with no store, and takes it back', async () => {
		const ada = await user()
		const until = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
		// RevenueCat does not know the payer yet: the grant creates it.
		await revenueCat.grantEntitlement({
			payer: ada,
			entitlement: 'premium',
			until,
		})
		expect(await Subscriptions.findMany({}, M)).toMatchObject([
			{
				store: 'promotional',
				storeProduct: null,
				product: null,
				givesAccess: true,
				entitlements: ['premium'],
				willRenew: false,
				currentPeriodEnd: until,
				amount: null,
			},
		])
		await revenueCat.revokeEntitlement({ payer: ada, entitlement: 'premium' })
		expect(await Subscriptions.findMany({}, M)).toMatchObject([
			{ store: 'promotional', givesAccess: false, status: 'expired' },
		])
	})

	it('takes nothing back from a payer RevenueCat does not know', async () => {
		const ada = await user()
		await revenueCat.revokeEntitlement({ payer: ada, entitlement: 'premium' })
		expect(await Subscriptions.count({}, M)).toBe(0)
	})

	it('replaces a grant it holds, so its end is the one given (D-468)', async () => {
		// A paid subscription giving the entitlement is no grant to revoke.
		const ada = await subscribed({})
		const [at18h, at19h, at20h] = [hoursOn(18), hoursOn(19), hoursOn(20)]
		const grantOf = async (until: Date) => {
			const before = fake.calls.length
			await revenueCat.grantEntitlement({
				payer: ada,
				entitlement: 'premium',
				until,
			})
			// The calls up to the grant, the cached entitlements' and its
			// sync's left out.
			const made = fake.calls
				.slice(before)
				.map(({ method, path }) => `${method} ${path.split('/').pop()}`)
				.filter((call) => call !== 'GET entitlements')
			return made.slice(0, made.indexOf(grant) + 1)
		}
		const read = 'GET subscriptions'
		const grant = 'POST grant_entitlement'
		const revoke = 'POST revoke_granted_entitlement'
		expect(await grantOf(at18h)).toStrictEqual([read, grant])
		expect(await grantOf(at19h)).toStrictEqual([read, revoke, grant])
		const promotional = { where: { store: 'promotional' } }
		const rows = await Subscriptions.findMany(promotional, M)
		expect(rows.map((row) => [row.givesAccess, row.currentPeriodEnd])).toEqual(
			expect.arrayContaining([
				[false, at18h],
				[true, at19h],
			]),
		)
		// Revoked: no grant is held any more, of `premium` or another.
		await revenueCat.revokeEntitlement({ payer: ada, entitlement: 'premium' })
		fake.entitlements.push({ id: 'entl_silver', lookup_key: 'silver' })
		await revenueCat.grantEntitlement({
			payer: ada,
			entitlement: 'silver',
			until: at20h,
		})
		expect(await grantOf(at20h)).toStrictEqual([read, grant])
	})

	it('throws when RevenueCat ignores the grant (D-468 point 4)', async () => {
		const ada = await user()
		const grant = (until: Date) =>
			revenueCat.grantEntitlement({ payer: ada, entitlement: 'premium', until })
		await grant(hoursOn(24))
		// RevenueCat ignores a grant ending within two hours of the revoked
		// one's end, which is now.
		await expect(grant(hoursOn(1))).rejects.toThrow(
			'RevenueCat ignored the grant of premium until',
		)
		const promotional = { where: { store: 'promotional' } }
		const rows = await Subscriptions.findMany(promotional, M)
		expect(rows.map((row) => row.givesAccess)).toStrictEqual([false])
		await grant(hoursOn(3))
		const after = await Subscriptions.findMany(promotional, M)
		expect(after.filter((row) => row.givesAccess)).toHaveLength(1)
		// A grant that gives access, but ends when `until` does not, is not it.
		const held = fake
			.customer(ada.id)
			.subscriptions.filter((one) => one.gives_access)
			.map(({ entitlements, ...rest }) => ({
				...rest,
				next_product_id: undefined,
				object: 'subscription',
				entitlements: page(entitlements.map((key) => ({ lookup_key: key }))),
				pending_changes: null,
			}))
		const list = { status: 200, body: page(held) }
		const done = { status: 200, body: { object: 'customer', id: ada.id } }
		fake.failures.push(list, done, done, list)
		await expect(grant(hoursOn(30))).rejects.toThrow('ignored the grant')
		expect(fake.failures).toStrictEqual([])
	})

	it('is not a live subscription: no portal, nothing to cancel', async () => {
		const ada = await user()
		const until = new Date(Date.now() + 60_000)
		await revenueCat.grantEntitlement({
			payer: ada,
			entitlement: 'premium',
			until,
		})
		await expect(revenueCat.portal({ payer: ada })).rejects.toMatchObject({
			code: 'NOT_SUBSCRIBED',
		})
		await revenueCat.cancelAtPeriodEnd(ada)
	})

	it('reads the entitlements once for grants of one it does not know', async () => {
		const [ada, bob] = [await user(), await user()]
		const until = new Date(Date.now() + 24 * 60 * 60 * 1000)
		fake.entitlements.push({ id: 'entl_gold', lookup_key: 'gold' })
		const before = fake.calls.length
		await Promise.all(
			[ada, bob].map((payer) =>
				revenueCat.grantEntitlement({ payer, entitlement: 'gold', until }),
			),
		)
		fake.entitlements.pop()
		const reads = fake.calls
			.slice(before)
			.filter((call) => call.path === '/entitlements')
		expect(reads).toHaveLength(1)
	})

	it('refuses an end past or an entitlement the project lacks', async () => {
		const ada = await user()
		const past = new Date(Date.now() - 1)
		await expect(
			revenueCat.grantEntitlement({
				payer: ada,
				entitlement: 'premium',
				until: past,
			}),
		).rejects.toThrow('until is a Date to come')
		const until = new Date(Date.now() + 60_000)
		await expect(
			revenueCat.grantEntitlement({ payer: ada, entitlement: 'gold', until }),
		).rejects.toThrow('gold is no entitlement of the project')
		await expect(
			revenueCat.revokeEntitlement({ payer: ada, entitlement: 'gold' }),
		).rejects.toThrow('gold is no entitlement of the project')
	})
})

describe('revenueCat.grant and revenueCat.spend', () => {
	it('move the shared ledger', async () => {
		const ada = await user()
		await revenueCat.grant(ada, gems(30), { reason: 'welcome' })
		await revenueCat.spend(ada, gems(20), { reason: 'boost' })
		await expect(
			revenueCat.spend(ada, gems(20), { reason: 'boost' }),
		).rejects.toMatchObject({ code: 'NOT_ENOUGH_CREDITS' })
		expect(await Balance.findMany({}, M)).toMatchObject([{ amount: 10 }])
	})
})

describe('revenueCat.sync', () => {
	it('refuses a payer the application lacks', async () => {
		await expect(revenueCat.sync({ id: 'gone' })).rejects.toMatchObject({
			code: 'NOT_FOUND',
		})
	})
})
