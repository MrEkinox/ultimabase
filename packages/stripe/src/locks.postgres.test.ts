// The plugin's locks on PostgreSQL, where transactions run at once: the
// writes about a payer run one at a time under its customer's row (D-419),
// concurrent spends and grants keep a balance at its history, never below
// zero (D-374, D-424), and a payment two syncs settle at once gives once
// (D-467).
import { setTimeout } from 'node:timers/promises'
import { httpPlugin } from '@ultimabase/http'
import { jobsPlugin } from '@ultimabase/jobs'
import { settleCredits } from '@ultimabase/credits/internal'
import type { Logger } from 'ultimabase'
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

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
	await stop?.()
	stop = undefined
})

async function start(url: string): Promise<void> {
	const app = defineApp({
		database: database(url),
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

/** What `run` gives, or the code it fails with. */
const outcome = async (run: Promise<unknown>): Promise<string> =>
	run.then(
		() => 'ok',
		(error: unknown) => (error instanceof PublicError ? error.code : 'error'),
	)

for (const url of urls) {
	const host = new URL(url).host

	it(`runs the writes about a payer one at a time on ${host}`, async () => {
		await start(url)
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
		await start(url)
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
		await start(url)
		const user = await User.create({ data: { email: 'c@x.test' } }, M)
		const logger: Logger = {
			info: () => undefined,
			warn: () => undefined,
			error: () => undefined,
			child: () => logger,
		}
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
}
