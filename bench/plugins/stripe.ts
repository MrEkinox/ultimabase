// stripe (D-371, D-374, D-377): `stripe.grant` and `stripe.spend`, beside the
// same transactions written by hand on plain models, and one webhook event
// with its job, on the fake Stripe account: no key, no network.
import { httpPlugin } from '@ultimabase/http'
import { jobsPlugin } from '@ultimabase/jobs'
import {
	defineBalance,
	defineCreditHistory,
	defineCredit,
	defineProduct,
	defineSubscription,
	stripe,
	stripePayer,
	stripePlugin,
} from '@ultimabase/stripe'
import { fakeStripe } from '@ultimabase/stripe/testing'
import {
	allow,
	defineApp,
	defineEnum,
	defineModel,
	transaction,
} from 'ultimabase'
import { runJobs } from '../../packages/testing/src/run-jobs.ts'
import type { Suite } from './shared.ts'
import { M } from './shared.ts'

const User = defineModel({
	name: 'User',
	use: [stripePayer()],
	fields: (f) => ({ email: f.string() }),
})
const Plan = defineEnum('Plan', ['pro'])
const Period = defineEnum('Period', ['monthly'])
const Subscription = defineSubscription({
	name: 'Subscription',
	payer: () => User,
	product: Plan,
	price: Period,
}).with({ access: { read: allow.public } })
const Balance = defineBalance({
	name: 'Balance',
	owner: () => User,
}).with({ access: { read: allow.public } })
const CreditHistory = defineCreditHistory({
	name: 'CreditHistory',
	owner: () => User,
}).with({ access: { read: allow.public } })

const gems = defineCredit({ key: 'gems' })
const pro = defineProduct({
	key: 'pro',
	name: 'Pro',
	prices: { monthly: { amount: 9_90, every: 'month', gives: [gems(100)] } },
})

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

const names = {
	grant: 'stripe.grant, 10 gems',
	spend: 'stripe.spend, 1 gem',
} as const
const reason = 'bench'
const many = 1_000_000_000

const fake = fakeStripe()

/** Starts with `NODE_ENV=development`, so that the catalog is applied to the fake. */
const developing =
	<T>(start: () => Promise<T>) =>
	async (): Promise<T> => {
		const before = process.env['NODE_ENV']
		process.env['NODE_ENV'] = 'development'
		try {
			return await start()
		} finally {
			if (before === undefined) Reflect.deleteProperty(process.env, 'NODE_ENV')
			else process.env['NODE_ENV'] = before
		}
	}

export const stripeSuite: Suite = {
	plugin: 'stripe',
	with: {
		app: (database, logger) => {
			const app = defineApp({
				database,
				models: [User, Subscription, Balance, CreditHistory],
				plugins: [
					httpPlugin({ port: 0 }),
					jobsPlugin({ jobs: [] }),
					stripePlugin({
						keys: { secret: fake.secret, webhook: fake.webhookSecret },
						currency: 'eur',
						products: [pro],
						portal: { returnUrl: 'https://app.test/account' },
					}),
				],
				logger,
			})
			return {
				start: developing(async () => app.start()),
				stop: async () => app.stop(),
			}
		},
		cases: async ({ origin }) => {
			const owner = await User.create({ data: { email: 'ada@example.com' } }, M)
			await stripe.grant(owner, gems(many), { reason })
			// A subscription, paid: each run, Stripe sends its update again.
			const url = await stripe.checkout({
				payer: owner,
				product: pro,
				price: 'monthly',
				successUrl: 'https://app.test/paid?session={CHECKOUT_SESSION_ID}',
				cancelUrl: 'https://app.test/shop',
			})
			const id = fake.pay(url)
			await fake.deliver(origin)
			await runJobs()
			return [
				{
					name: names.grant,
					run: async () => stripe.grant(owner, gems(10), { reason }),
				},
				{
					name: names.spend,
					run: async () => stripe.spend(owner, gems(1), { reason }),
				},
				{
					name: 'webhook, a subscription updated, until its job ran',
					prepare: async () => {
						fake.update(id, {})
						return ''
					},
					run: async () => {
						await fake.deliver(origin)
						await runJobs()
					},
				},
			]
		},
	},
	without: {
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
	},
}
