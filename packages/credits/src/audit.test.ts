// The balance audit (D-379 point 2, D-462 point 1), which each payment
// plugin's daily job runs: it logs each balance that is not the sum of its
// history, whichever side lacks a row, across pages of owners.
import type { Logger } from 'ultimabase'
import { defineApp, defineModel, master, memory } from 'ultimabase'
import { afterEach, expect, it } from 'vitest'
import { creditsPlugin, defineBalance, defineCreditHistory } from './index.ts'
import { auditBalances } from './internal.ts'

const M = { as: master }

const User = defineModel({
	name: 'User',
	fields: (f) => ({ email: f.string({ unique: true }) }),
})
const owner = () => User
const Balance = defineBalance({ name: 'Balance', owner })
const CreditHistory = defineCreditHistory({ name: 'CreditHistory', owner })

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
	await stop?.()
	stop = undefined
})

async function started(): Promise<void> {
	const app = defineApp({
		database: memory(),
		models: [User, Balance, CreditHistory],
		plugins: [creditsPlugin()],
	})
	await app.start()
	stop = () => app.stop()
}

const ignored = () => undefined

/** The audit's logged differences, as `{ owner, credit, balance, history }`. */
async function audited(): Promise<object[]> {
	const logged: object[] = []
	const logger: Logger = {
		info: ignored,
		warn: ignored,
		error: (details: unknown) => {
			if (typeof details === 'object' && details !== null) logged.push(details)
		},
		child: () => logger,
	}
	const models = {
		balance: { queries: Balance },
		history: { queries: CreditHistory },
		owner: { queries: User },
	}
	await auditBalances(models, logger)
	return logged
}

const user = (email: string) => User.create({ data: { email } }, M)
const held = (id: string, credit: string, amount: number) =>
	Balance.create({ data: { owner: { connect: { id } }, credit, amount } }, M)
const moved = (id: string, credit: string, change: number) =>
	CreditHistory.create(
		{ data: { owner: { connect: { id } }, credit, change, reason: 'gift' } },
		M,
	)

it('logs a balance without its history, and a history without its balance', async () => {
	await started()
	const kept = await user('kept@example.com')
	await held(kept.id, 'gems', 7)
	await moved(kept.id, 'gems', 10)
	await moved(kept.id, 'gems', -3)
	const lone = await user('lone@example.com')
	await held(lone.id, 'gems', 5)
	const lost = await user('lost@example.com')
	await moved(lost.id, 'stars', 4)
	expect(await audited()).toEqual(
		expect.arrayContaining([
			{ owner: lone.id, credit: 'gems', balance: 5, history: 0 },
			{ owner: lost.id, credit: 'stars', balance: 0, history: 4 },
		]),
	)
	expect(await audited()).toHaveLength(2)
})

it('reads every page of owners', async () => {
	await started()
	expect(await audited()).toEqual([])
	// One page is 500 owners: the 501st is read on the second.
	const owners = []
	for (let at = 0; at < 501; at += 1) {
		owners.push(await user(`payer${String(at).padStart(3, '0')}@example.com`))
	}
	const last = owners.toSorted((a, b) => (a.id < b.id ? -1 : 1)).at(-1)
	if (last === undefined) throw new Error('No owner.')
	await held(last.id, 'gems', 2)
	expect(await audited()).toEqual([
		{ owner: last.id, credit: 'gems', balance: 2, history: 0 },
	])
})
