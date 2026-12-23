// What a payment plugin gives (D-374, D-462 point 4): a paid payment gives
// its credits once, a lost one takes back what it gave once, down to zero,
// and a refund its store reverses gives back what it took (D-466).
import type { Logger } from 'ultimabase'
import { defineApp, defineModel, master, memory, transaction } from 'ultimabase'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
	credits,
	creditsPlugin,
	defineBalance,
	defineCredit,
	defineCreditHistory,
} from './index.ts'
import { settleCredits } from './internal.ts'

const M = { as: master }
const gems = defineCredit({ key: 'gems' })
const User = defineModel({
	name: 'User',
	fields: (f) => ({ email: f.string({ unique: true }) }),
})
const owner = () => User
const Balance = defineBalance({ name: 'Balance', owner })
const CreditHistory = defineCreditHistory({ name: 'CreditHistory', owner })
const app = defineApp({
	database: memory(),
	models: [User, Balance, CreditHistory],
	plugins: [creditsPlugin()],
})
beforeAll(() => app.start())
afterAll(() => app.stop())

const warn = vi.fn<(bindings: object | string, message?: string) => void>()
const logger: Logger = {
	info: () => undefined,
	warn,
	error: () => undefined,
	child: () => logger,
}
const settle = (
	id: string,
	payment: { id: string; lost: boolean; restores?: boolean },
) =>
	transaction(async () =>
		settleCredits(logger, id, payment, new Map([['gems', 10]]), 'purchase'),
	)
const amount = async (id: string) =>
	(await Balance.findMany({ where: { owner: { is: { id } } } }, M))[0]?.amount
const changes = async (payment: string) =>
	(
		await CreditHistory.findMany(
			{ where: { payment }, orderBy: { createdAt: 'asc' } },
			M,
		)
	).map(({ change, reason }) => `${reason} ${change}`)

describe('settleCredits', () => {
	it('gives once, and takes back once', async () => {
		const { id } = await User.create({ data: { email: 'a@example.com' } }, M)
		await settle(id, { id: 'pay_1', lost: false })
		await settle(id, { id: 'pay_1', lost: false })
		expect(await amount(id)).toBe(10)
		await settle(id, { id: 'pay_1', lost: true })
		await settle(id, { id: 'pay_1', lost: true })
		expect(await amount(id)).toBe(0)
		expect(await changes('pay_1')).toEqual(['purchase 10', 'refund -10'])
		expect(warn).not.toHaveBeenCalled()
	})

	it('gives no more once taken back, its give row gone by Master', async () => {
		const { id } = await User.create({ data: { email: 'm@example.com' } }, M)
		await settle(id, { id: 'pay_m', lost: false })
		await settle(id, { id: 'pay_m', lost: true })
		await CreditHistory.deleteMany(
			{ where: { payment: 'pay_m', reason: 'purchase' } },
			M,
		)
		await settle(id, { id: 'pay_m', lost: true })
		expect(await amount(id)).toBe(0)
		expect(await changes('pay_m')).toEqual(['refund -10'])
	})

	it('takes back down to zero what was spent, and says so', async () => {
		const { id } = await User.create({ data: { email: 'b@example.com' } }, M)
		await settle(id, { id: 'pay_2', lost: false })
		await credits.spend({ id }, gems(7), { reason: 'boost' })
		await settle(id, { id: 'pay_2', lost: true })
		expect(await amount(id)).toBe(0)
		expect(await changes('pay_2')).toEqual(['purchase 10', 'refund -3'])
		expect(warn).toHaveBeenCalledWith(
			{ owner: id, credit: 'gems', payment: 'pay_2', spent: 7 },
			'gems of a refunded payment were already spent: they stay spent.',
		)
	})

	it('a payment first seen lost gives and takes back at once', async () => {
		const { id } = await User.create({ data: { email: 'c@example.com' } }, M)
		await settle(id, { id: 'pay_3', lost: true })
		expect(await amount(id)).toBe(0)
		expect(await changes('pay_3')).toEqual(['purchase 10', 'refund -10'])
	})

	it('takes back from the owner it gave to, when another settles the refund', async () => {
		const ada = await User.create({ data: { email: 'd@example.com' } }, M)
		const bob = await User.create({ data: { email: 'e@example.com' } }, M)
		await settle(ada.id, { id: 'pay_4', lost: false })
		// A transfer: Bob's sync now reads the payment, refunded.
		await settle(bob.id, { id: 'pay_4', lost: true })
		expect(await amount(ada.id)).toBe(0)
		expect(await amount(bob.id)).toBeUndefined()
		const rows = await CreditHistory.findMany(
			{
				where: { payment: 'pay_4' },
				orderBy: { createdAt: 'asc' },
				include: { owner: true },
			},
			M,
		)
		expect(rows.map((row) => [row.owner?.id, row.change])).toEqual([
			[ada.id, 10],
			[ada.id, -10],
		])
		expect(warn).not.toHaveBeenCalled()
	})

	it('gives back what a reversed refund took, to its owner, until refunded again', async () => {
		const ada = await User.create({ data: { email: 'f@example.com' } }, M)
		const bob = await User.create({ data: { email: 'g@example.com' } }, M)
		await settle(ada.id, { id: 'pay_5', lost: false })
		await credits.spend(ada, gems(7), { reason: 'boost' })
		await settle(ada.id, { id: 'pay_5', lost: true })
		// A transfer: Bob's sync now reads the payment, owned again, twice.
		await settle(bob.id, { id: 'pay_5', lost: false, restores: true })
		await settle(bob.id, { id: 'pay_5', lost: false, restores: true })
		expect([await amount(ada.id), await amount(bob.id)]).toEqual([3, undefined])
		await settle(ada.id, { id: 'pay_5', lost: true })
		expect(await amount(ada.id)).toBe(0)
		const rows = await CreditHistory.findMany(
			{
				where: { payment: 'pay_5' },
				orderBy: { createdAt: 'asc' },
				include: { owner: true },
			},
			M,
		)
		expect(rows.map((row) => [row.owner?.id, row.reason, row.change])).toEqual([
			[ada.id, 'purchase', 10],
			[ada.id, 'refund', -3],
			[ada.id, 'restored', 3],
			[ada.id, 'refund', -3],
		])
	})

	it('gives nothing back to a payment no longer lost, without its store’s word', async () => {
		const { id } = await User.create({ data: { email: 'h@example.com' } }, M)
		await settle(id, { id: 'pay_6', lost: true })
		await settle(id, { id: 'pay_6', lost: false })
		expect(await amount(id)).toBe(0)
		expect(await changes('pay_6')).toEqual(['purchase 10', 'refund -10'])
	})

	it('refuses a second gift of a payment’s credit, not a second refund', async () => {
		const { id } = await User.create({ data: { email: 'i@example.com' } }, M)
		const move = (reason: string, change: number) =>
			CreditHistory.create(
				{
					data: {
						owner: { connect: { id } },
						credit: 'gems',
						change,
						reason,
						payment: 'pay_7',
					},
				},
				M,
			)
		for (const reason of ['purchase', 'subscription']) {
			await move(reason, 10)
			await expect(move(reason, 10)).rejects.toMatchObject({
				code: 'UNIQUE_VIOLATION',
			})
		}
		await move('refund', -10)
		await move('refund', -10)
		expect(await changes('pay_7')).toEqual([
			'purchase 10',
			'subscription 10',
			'refund -10',
			'refund -10',
		])
	})
})
