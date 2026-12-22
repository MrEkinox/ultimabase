// The plugin's locks on PostgreSQL, where transactions run at once: the
// writes about a payer run one at a time under its customer's row (D-419),
// concurrent spends and grants keep a balance at its history, never below
// zero (D-374, D-424), and a payment two syncs settle at once gives once
// (D-467).
import { setTimeout } from 'node:timers/promises'
import { httpPlugin } from '@ultimabase/http'
import { jobsPlugin } from '@ultimabase/jobs'
import { settleCredits } from '@ultimabase/credits/internal'
import type { Adapter, Logger } from 'ultimabase'
import {
	defineApp,
	defineModel,
	master,
	PublicError,
	transaction,
} from 'ultimabase'
import { afterEach, expect, it } from 'vitest'
import { defineBalance, defineCreditHistory } from './billing.ts'
import { stripe } from './calls.ts'
import { defineCredit } from './index.ts'
import { customerRow, locked } from './customer.ts'
import { stripePayer, stripePlugin } from './plugin.ts'
import { database, urls } from './test/postgres.ts'

const M = { as: master }
const User = defineModel({
	name: 'User',
	use: [stripePayer()],
	fields: (f) => ({ email: f.string() }),
})
const Balance = defineBalance({ name: 'Balance', owner: () => User })
const History = defineCreditHistory({ name: 'History', owner: () => User })
const gems = defineCredit({ key: 'gems' })
const stars = defineCredit({ key: 'stars' })

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
	await stop?.()
	stop = undefined
})

/** `adapter`, each write in a transaction ending late: others come between. */
const slow = (adapter: Adapter): Adapter => ({
	...adapter,
	begin: async (options) => {
		const tx = await adapter.begin(options)
		return {
			...tx,
			write: async (changes) => {
				const rows = await tx.write(changes)
				await setTimeout(5)
				return rows
			},
		}
	},
})

async function start(adapter: Adapter): Promise<void> {
	const app = defineApp({
		database: adapter,
		models: [User, Balance, History],
		plugins: [
			httpPlugin(),
			jobsPlugin({ jobs: [] }),
			stripePlugin({
				keys: undefined,
				currency: 'eur',
				products: [],
				portal: { returnUrl: 'https://app.test/account' },
			}),
		],
	})
	await app.start()
	stop = async () => app.stop()
}

const logger: Logger = {
	info: () => undefined,
	warn: () => undefined,
	error: () => undefined,
	child: () => logger,
}

/** What `run` gives, or the code it fails with. */
const outcome = async (run: Promise<unknown>): Promise<string> =>
	run.then(
		() => 'ok',
		(error: unknown) => (error instanceof PublicError ? error.code : 'error'),
	)

for (const url of urls) {
	const host = new URL(url).host

	it(`runs the writes about a payer one at a time on ${host}`, async () => {
		await start(database(url))
		const user = await User.create({ data: { email: 'a@x.test' } }, M)
		const held = await customerRow('User', user.id)
		const steps: string[] = []
		await Promise.all(
			['a', 'b'].map(async (name) =>
				locked(held.id, async () => {
					steps.push(`${name} starts`)
					await setTimeout(50)
					steps.push(`${name} ends`)
				}),
			),
		)
		expect(steps.map((step) => step.slice(2))).toStrictEqual([
			'starts',
			'ends',
			'starts',
			'ends',
		])
	})

	it(`keeps a balance at its history under concurrent spends and grants on ${host}`, async () => {
		await start(database(url))
		const user = await User.create({ data: { email: 'b@x.test' } }, M)
		await stripe.grant(user, gems(10), { reason: 'gift' })
		const outcomes = await Promise.all([
			...Array.from({ length: 10 }, async () =>
				outcome(stripe.spend(user, gems(3), { reason: 'use' })),
			),
			...Array.from({ length: 10 }, async () =>
				outcome(stripe.grant(user, gems(1), { reason: 'gift' })),
			),
		])
		const owner = { owner: { is: { id: user.id } } }
		const amounts = (await Balance.findMany({ where: owner }, M)).map(
			({ amount }) => amount,
		)
		const moves = await History.findMany({ where: owner }, M)
		const spent = moves.filter(({ reason }) => reason === 'use').length
		const sum = moves.reduce((total, { change }) => total + change, 0)
		// Each spend that passed is in the history, each other one refused.
		expect(outcomes.filter((given) => given === 'ok')).toHaveLength(10 + spent)
		expect(
			outcomes.every((given) => ['ok', 'NOT_ENOUGH_CREDITS'].includes(given)),
		).toBe(true)
		expect(amounts).toStrictEqual([sum])
		expect(sum).toBeGreaterThanOrEqual(0)
		expect(sum).toBe(20 - 3 * spent)
	})

	it(`gives a payment's credits once when two syncs settle it at once on ${host}`, async () => {
		await start(database(url))
		const user = await User.create({ data: { email: 'c@x.test' } }, M)
		const sums = new Map([['gems', 10]])
		// Each reads no move, gives, and holds its transaction open a while.
		const outcomes = await Promise.all(
			['a', 'b'].map(async () =>
				outcome(
					transaction(async () => {
						const paid = { id: 'pi_race', lost: false }
						await settleCredits(logger, user.id, paid, sums, 'purchase')
						await setTimeout(100)
					}),
				),
			),
		)
		const owner = { owner: { is: { id: user.id } } }
		const balances = await Balance.findMany({ where: owner }, M)
		const moves = await History.findMany({ where: owner }, M)
		expect(outcomes.toSorted()).toStrictEqual(['UNIQUE_VIOLATION', 'ok'])
		expect(balances.map(({ amount }) => amount)).toStrictEqual([10])
		expect(moves.map(({ change }) => change)).toStrictEqual([10])
	})

	it(`takes a refund back, and gives it back, once when two syncs settle it at once on ${host}`, async () => {
		await start(database(url))
		const user = await User.create({ data: { email: 'd@x.test' } }, M)
		const sums = new Map([['gems', 500]])
		const settle = async (id: string, lost: boolean) =>
			transaction(async () => {
				const payment = { id, lost, restores: true }
				await settleCredits(logger, user.id, payment, sums, 'purchase')
				await setTimeout(50)
			})
		await settle('pi_a', false)
		await settle('pi_b', false)
		const state = async () => {
			const owner = { owner: { is: { id: user.id } } }
			const moves = await History.findMany({ where: owner }, M)
			return {
				balances: (await Balance.findMany({ where: owner }, M)).map(
					({ amount }) => amount,
				),
				moves: moves.map(({ change }) => change).toSorted((a, b) => a - b),
			}
		}
		await Promise.all([settle('pi_a', true), settle('pi_a', true)])
		expect(await state()).toStrictEqual({
			balances: [500],
			moves: [-500, 500, 500],
		})
		await Promise.all([settle('pi_a', false), settle('pi_a', false)])
		expect(await state()).toStrictEqual({
			balances: [1000],
			moves: [-500, 500, 500, 500],
		})
	})

	it(`grants and spends credits named in any order at once on ${host}`, async () => {
		await start(database(url))
		const both = [
			[gems(1), stars(1)],
			[stars(1), gems(1)],
		]
		const users = await Promise.all(
			Array.from({ length: 10 }, async (_, nth) =>
				User.create({ data: { email: `e${nth}@x.test` } }, M),
			),
		)
		// The first grants create the balances, the next ones find them.
		for (const reason of ['first', 'next']) {
			const outcomes = await Promise.all(
				users.flatMap((user) =>
					both.map(async (credits) =>
						outcome(
							transaction(async () => {
								await stripe.grant(user, credits, { reason })
								if (reason === 'next') {
									await stripe.spend(user, credits, { reason })
								}
							}),
						),
					),
				),
			)
			expect(new Set(outcomes)).toStrictEqual(new Set(['ok']))
		}
	})

	it(`grants and spends at once balances created in another order on ${host}`, async () => {
		await start(slow(database(url)))
		const both = [gems(1), stars(1)]
		const user = await User.create({ data: { email: 'f@x.test' } }, M)
		// Locks go by id: the stars before the gems.
		await stripe.grant(user, stars(9), { reason: 'first' })
		await stripe.grant(user, gems(9), { reason: 'first' })
		const outcomes = await Promise.all(
			Array.from({ length: 8 }, async (_, nth) =>
				outcome(
					nth % 2 === 0
						? stripe.grant(user, both, { reason: 'next' })
						: stripe.spend(user, both, { reason: 'next' }),
				),
			),
		)
		expect(new Set(outcomes)).toStrictEqual(new Set(['ok']))
	})
}
