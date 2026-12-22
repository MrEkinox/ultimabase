// The ledger alone (D-462): `creditsPlugin()` with no payment plugin; the
// application grants and spends credits, each move written to its history,
// and a ledger row goes with its owner, alone only by Master (D-425).
import { asUser } from '@ultimabase/testing'
import { defineApp, defineModel, master, memory, transaction } from 'ultimabase'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	credits,
	creditsPlugin,
	defineBalance,
	defineCredit,
	defineCreditHistory,
} from './index.ts'

const M = { as: master }
const gems = defineCredit({ key: 'gems' })
const stars = defineCredit({ key: 'stars' })

const User = defineModel({
	name: 'User',
	fields: (f) => ({ email: f.string({ unique: true }) }),
}).with({ access: { read: () => true, delete: () => true } })
const owner = () => User
const Balance = defineBalance({ name: 'Balance', owner }).with({
	access: { read: () => true, delete: () => true },
})
const CreditHistory = defineCreditHistory({ name: 'CreditHistory', owner })

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
	await stop?.()
	stop = undefined
	vi.restoreAllMocks()
})

/** Starts an application of `models` with the plugin; stopped after the test. */
async function started(
	models: Parameters<typeof defineApp>[0]['models'],
): Promise<void> {
	const app = defineApp({
		database: memory(),
		models,
		plugins: [creditsPlugin()],
	})
	await app.start()
	stop = () => app.stop()
}

const ada = () => User.create({ data: { email: 'ada@example.com' } }, M)
const balances = async (id: string) =>
	Object.fromEntries(
		(await Balance.findMany({ where: { owner: { is: { id } } } }, M)).map(
			(row) => [row.credit, row.amount],
		),
	)
const moves = async () =>
	(await CreditHistory.findMany({ orderBy: { createdAt: 'asc' } }, M)).map(
		({ credit, change, reason, payment }) => ({
			credit,
			change,
			reason,
			payment,
		}),
	)

// A credit amount as written by hand, which defineCredit would refuse.
const raw = (amount: number) => ({ credit: 'gems', amount })

describe('credits.grant and credits.spend', () => {
	it('grant adds to each balance, and writes each move', async () => {
		await started([User, Balance, CreditHistory])
		const user = await ada()
		await credits.grant(user, gems(10), { reason: 'daily' })
		await credits.grant(user, [gems(5), stars(2), gems(1)], { reason: 'quest' })
		expect(await balances(user.id)).toEqual({ gems: 16, stars: 2 })
		expect(await moves()).toEqual([
			{ credit: 'gems', change: 10, reason: 'daily', payment: null },
			{ credit: 'gems', change: 6, reason: 'quest', payment: null },
			{ credit: 'stars', change: 2, reason: 'quest', payment: null },
		])
	})

	it('spend lowers each balance, or refuses with nothing changed', async () => {
		await started([User, Balance, CreditHistory])
		const user = await ada()
		await credits.grant(user, [gems(10), stars(1)], { reason: 'gift' })
		await credits.spend(user, gems(4), { reason: 'boost' })
		expect(await balances(user.id)).toEqual({ gems: 6, stars: 1 })
		const refused = credits.spend(user, [gems(6), stars(2)], { reason: 'x' })
		await expect(refused).rejects.toMatchObject({
			code: 'NOT_ENOUGH_CREDITS',
			message: 'Not enough stars.',
			details: { credit: 'stars', balance: 1, needed: 2 },
		})
		// A credit never held is a balance of zero.
		await expect(
			credits.spend(user, defineCredit({ key: 'coins' })(1), { reason: 'x' }),
		).rejects.toMatchObject({
			details: { credit: 'coins', balance: 0, needed: 1 },
		})
		expect(await balances(user.id)).toEqual({ gems: 6, stars: 1 })
		expect((await moves()).map(({ change }) => change)).toEqual([10, 1, -4])
	})

	it('refuse an amount defineCredit would not make: a negative spend adds', async () => {
		await started([User, Balance, CreditHistory])
		const user = await ada()
		await credits.grant(user, gems(1), { reason: 'gift' })
		await expect(
			credits.spend(user, raw(-500), { reason: 'boost' }),
		).rejects.toThrow('credits.spend: -500 gems is no positive integer.')
		for (const amount of [0, 1.5, -1, Number.NaN]) {
			await expect(
				credits.grant(user, [gems(1), raw(amount)], { reason: 'x' }),
			).rejects.toThrow(TypeError)
		}
		expect(await balances(user.id)).toEqual({ gems: 1 })
		expect(await moves()).toHaveLength(1)
	})

	it('spend runs in the caller’s transaction, which a later throw rolls back', async () => {
		await started([User, Balance, CreditHistory])
		const user = await ada()
		await credits.grant(user, gems(3), { reason: 'gift' })
		await expect(
			transaction(async () => {
				await credits.spend(user, gems(3), { reason: 'boost' })
				throw new Error('the boost failed')
			}),
		).rejects.toThrow('the boost failed')
		expect(await balances(user.id)).toEqual({ gems: 3 })
	})

	it('needs the ledger’s models', async () => {
		await started([User])
		const user = await ada()
		await expect(credits.grant(user, gems(1), { reason: 'x' })).rejects.toThrow(
			'credits.grant needs a model defineBalance returned.',
		)
		await expect(credits.spend(user, gems(1), { reason: 'x' })).rejects.toThrow(
			'credits.spend needs a model defineBalance returned.',
		)
	})
})

describe('the ledger’s models', () => {
	it('go with their owner, and alone only by Master (D-425)', async () => {
		await started([User, Balance, CreditHistory])
		const user = await ada()
		await credits.grant(user, gems(3), { reason: 'gift' })
		const [row] = await Balance.findMany({}, M)
		const as = { as: asUser({ id: user.id }) }
		await expect(
			Balance.delete({ where: { id: String(row?.id) } }, as),
		).rejects.toMatchObject({
			code: 'ACCESS_DENIED',
			message: 'Balance delete refused.',
		})
		expect(await balances(user.id)).toEqual({ gems: 3 })
		await User.delete({ where: { id: user.id } }, as)
		expect(await Balance.count({}, M)).toBe(0)
		expect(await CreditHistory.count({}, M)).toBe(0)
		const other = await ada()
		await credits.grant(other, gems(1), { reason: 'gift' })
		const [kept] = await Balance.findMany({}, M)
		await Balance.delete({ where: { id: String(kept?.id) } }, M)
		expect(await Balance.count({}, M)).toBe(0)
	})

	it('refuse a write rule, a second model, and an owner of their own', async () => {
		const opened = defineBalance({ name: 'Opened', owner }).with({
			access: { update: () => true },
		})
		await expect(started([User, opened, CreditHistory])).rejects.toThrow(
			'Opened: only grant, spend and the payment plugins write it, so its access has no create, update or write rule, as { read: … }.',
		)
		const Second = defineBalance({ name: 'Second', owner })
		await expect(
			started([User, Balance, Second, CreditHistory]),
		).rejects.toThrow(
			'models lists two models defineBalance returned: an application has one.',
		)
		await expect(started([User, Balance])).rejects.toThrow(
			'Balance needs its history: declare it with defineCreditHistory.',
		)
		const Team = defineModel({
			name: 'Team',
			fields: (f) => ({ name: f.string() }),
		})
		const TeamHistory = defineCreditHistory({
			name: 'TeamHistory',
			owner: () => Team,
		})
		await expect(started([User, Team, Balance, TeamHistory])).rejects.toThrow(
			"Balance's owner and TeamHistory's owner are one model.",
		)
	})

	it('take the application’s own fields and indexes, not the ones they add', async () => {
		const Tagged = defineBalance({
			name: 'Tagged',
			owner,
			fields: (f) => ({ note: f.string({ optional: true }) }),
			indexes: [{ fields: ['note'] }],
		})
		await started([User, Tagged, CreditHistory])
		const user = await ada()
		await credits.grant(user, gems(2), { reason: 'gift' })
		const [row] = await Tagged.findMany({}, M)
		await Tagged.update(
			{ where: { id: String(row?.id) }, data: { note: 'vip' } },
			M,
		)
		expect(
			await Tagged.findMany({ select: { note: true, amount: true } }, M),
		).toEqual([{ note: 'vip', amount: 2 }])
		expect(() =>
			defineCreditHistory({
				name: 'Taken',
				owner,
				// The types let it by; the start refuses it.
				fields: (f) => ({ change: f.string() }),
			}),
		).toThrow(
			'defineCreditHistory(Taken): change is a field defineCreditHistory adds.',
		)
		expect(() =>
			// @ts-expect-error: the owner is its model's thunk.
			defineBalance({ name: 'Thunkless', owner: User }),
		).toThrow('defineBalance(Thunkless): owner is () => its model.')
		expect(() =>
			// @ts-expect-error: a ledger model takes no access in its definition.
			defineBalance({ name: 'Ruled', owner, access: {} }),
		).toThrow('Ruled')
	})
})
