// A ledger row goes with its owner, and alone only by Master (D-425): a
// history row a payer deletes would let its payment give again.
import { asUser, testApplication } from '@ultimabase/testing'
import { allow } from 'ultimabase'
import { describe, expect, it } from 'vitest'
import { defineCreditHistory } from './billing.ts'
import { revenueCat } from './calls.ts'
import {
	Balance,
	gems,
	M,
	purchase,
	Purchases,
	revenueCatApp,
	Subscriptions,
	User,
} from './test/app.ts'

const History = defineCreditHistory({
	name: 'CreditHistory',
	owner: () => User,
}).with({ access: { read: allow.public, delete: allow.public } })

const { app, fake } = revenueCatApp({}, [
	Subscriptions,
	Purchases,
	Balance,
	History,
])
const test = testApplication(app)

const gemsOf = async (owner: { readonly id: string }) => {
	const where = { owner: { is: { id: owner.id } }, credit: 'gems' }
	return (await Balance.findFirst({ where }, M))?.amount ?? 0
}

describe('a ledger row', () => {
	it('is not deleted by its payer, so its payment gives once', async () => {
		const ada = await User.create({ data: { email: 'ada@example.com' } }, M)
		fake.customer(ada.id).purchases.push(purchase(ada.id, 'gems_500'))
		await revenueCat.sync(ada)
		const rows = await History.findMany({}, M)
		await expect(
			History.deleteMany({}, { as: asUser(ada) }),
		).rejects.toMatchObject({ code: 'ACCESS_DENIED' })
		await revenueCat.sync(ada)
		expect(await History.findMany({}, M)).toEqual(rows)
		expect(await gemsOf(ada)).toBe(500)
	})

	it('goes with its payer', async () => {
		const ada = await User.create({ data: { email: 'ada@example.com' } }, M)
		fake.customer(ada.id).purchases.push(purchase(ada.id, 'gems_500'))
		await revenueCat.sync(ada)
		await User.delete({ where: { id: ada.id } }, M)
		expect(await History.count({}, M)).toBe(0)
	})

	it('asks once to close its customer, however long the history', async () => {
		const ada = await User.create({ data: { email: 'ada@example.com' } }, M)
		for (const reason of ['daily', 'support', 'daily']) {
			await revenueCat.grant(ada, gems(1), { reason })
		}
		const where = { id: ada.id }
		const asked = await test.queries(() => User.delete({ where }, M))
		// Its balance asks, not each move of its history.
		const written = asked.filter((query) => query === 'write JobsRun')
		expect(written).toHaveLength(1)
	})
})
