// credits (D-462, D-464): `credits.grant` and `credits.spend` with no payment
// plugin, beside the same transactions written by hand on plain models,
// which the Stripe suite compares with too.
import {
	credits,
	creditsPlugin,
	defineBalance,
	defineCredit,
	defineCreditHistory,
} from '@ultimabase/credits'
import { allow, defineApp, defineModel, transaction } from 'ultimabase'
import type { Setup, Suite } from './shared.ts'
import { M } from './shared.ts'

const User = defineModel({
	name: 'User',
	fields: (f) => ({ email: f.string() }),
})
const Balance = defineBalance({
	name: 'Balance',
	owner: () => User,
}).with({ access: { read: allow.public } })
const CreditHistory = defineCreditHistory({
	name: 'CreditHistory',
	owner: () => User,
}).with({ access: { read: allow.public } })

const gems = defineCredit({ key: 'gems' })
const reason = 'bench'
const many = 1_000_000_000

// The same balance and history, written by hand.
const PlainUser = defineModel({
	name: 'User',
	fields: (f) => ({ email: f.string() }),
})
const PlainBalance = defineModel({
	name: 'Balance',
	fields: (f) => ({
		owner: f.one(() => PlainUser, { onDelete: 'cascade' }),
		credit: f.string(),
		amount: f.number({ integer: true }),
	}),
	indexes: [{ fields: ['owner', 'credit'], unique: true }],
})
const PlainHistory = defineModel({
	name: 'CreditHistory',
	fields: (f) => ({
		owner: f.one(() => PlainUser, { onDelete: 'cascade' }),
		credit: f.string(),
		change: f.number({ integer: true }),
		reason: f.string(),
		payment: f.string({ optional: true }),
	}),
	indexes: [{ fields: ['payment'] }],
})

/** A grant of 10 gems and a spend of 1, by hand, under `names`. */
export const plainLedger = (names: {
	readonly grant: string
	readonly spend: string
}): Setup => ({
	app: (database, logger) =>
		defineApp({
			database,
			models: [PlainUser, PlainBalance, PlainHistory],
			logger,
		}),
	cases: async () => {
		const { id } = await PlainUser.create(
			{ data: { email: 'ada@example.com' } },
			M,
		)
		const owner = { connect: { id } }
		const credit = 'gems'
		const move = async (change: number) =>
			PlainHistory.create({ data: { owner, credit, change, reason } }, M)
		const grant = async (amount: number) =>
			transaction(async () => {
				await PlainBalance.upsert(
					{
						where: { owner: id, credit },
						create: { owner, credit, amount },
						update: { amount: { increment: amount } },
					},
					M,
				)
				await move(amount)
			})
		await grant(many)
		return [
			{ name: names.grant, run: async () => grant(10) },
			{
				name: names.spend,
				run: async () =>
					transaction(async () => {
						const where = { owner: { is: { id } }, credit: { in: [credit] } }
						const data = { amount: { increment: 0 } }
						const [row] = await PlainBalance.updateManyAndReturn(
							{ where, data },
							M,
						)
						if (row === undefined || row.amount < 1) {
							throw new Error('Not enough gems.')
						}
						await PlainBalance.update(
							{ where: { id: row.id }, data: { amount: { decrement: 1 } } },
							M,
						)
						await move(-1)
					}),
			},
		]
	},
})

const names = {
	grant: 'credits.grant, 10 gems',
	spend: 'credits.spend, 1 gem',
} as const

export const creditsSuite: Suite = {
	plugin: 'credits',
	with: {
		app: (database, logger) => {
			const app = defineApp({
				database,
				models: [User, Balance, CreditHistory],
				plugins: [creditsPlugin()],
				logger,
			})
			return { start: async () => app.start(), stop: async () => app.stop() }
		},
		cases: async () => {
			const owner = await User.create({ data: { email: 'ada@example.com' } }, M)
			await credits.grant(owner, gems(many), { reason })
			return [
				{
					name: names.grant,
					run: async () => credits.grant(owner, gems(10), { reason }),
				},
				{
					name: names.spend,
					run: async () => credits.spend(owner, gems(1), { reason }),
				},
			]
		},
	},
	without: plainLedger(names),
}
