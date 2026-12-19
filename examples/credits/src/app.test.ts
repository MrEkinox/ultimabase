// A player earns gems each day, spends them on a boost, and is refused one
// they cannot pay for; a client reads the balances over GraphQL and writes
// none.
import { testApplication } from '@ultimabase/testing'
import { asMaster } from 'ultimabase'
import { expect, it } from 'vitest'
import { app } from './app.ts'
import { Balance, CreditHistory, Player } from './models.ts'
import { buyBoost, dailyReward } from './rewards.ts'

const running = testApplication(app)

/** A GraphQL request, as a client sends it. */
async function graphql(query: string): Promise<unknown> {
	const response = await fetch(`${running.url}/graphql`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ query }),
	})
	return response.json()
}

it('gives gems each day, and spends them', async () => {
	const ada = await Player.create({ data: { name: 'Ada' } }, asMaster)
	for (let day = 0; day < 3; day += 1) await dailyReward(ada)
	await buyBoost(ada)
	//#region refused
	await expect(buyBoost(ada)).rejects.toMatchObject({
		code: 'NOT_ENOUGH_CREDITS',
		details: { credit: 'gems', balance: 5, needed: 25 },
	})
	//#endregion
	const moves = await CreditHistory.findMany(
		{ orderBy: { createdAt: 'asc' } },
		asMaster,
	)
	expect(moves.map(({ change, reason }) => `${reason} ${change}`)).toEqual([
		'daily 10',
		'daily 10',
		'daily 10',
		'boost -25',
	])
})

it('lets a client read the balances, and write none', async () => {
	const ada = await Player.create({ data: { name: 'Ada' } }, asMaster)
	await dailyReward(ada)
	const read =
		'{ balances { edges { node { credit amount owner { name } } } } }'
	expect(await graphql(read)).toEqual({
		data: {
			balances: {
				edges: [
					{ node: { credit: 'gems', amount: 10, owner: { name: 'Ada' } } },
				],
			},
		},
	})
	// No rule lets a client write a balance.
	const [balance] = await Balance.findMany({}, asMaster)
	const written = await graphql(
		`mutation { updateBalance(where: { id: "${String(balance?.id)}" }, data: { amount: 1000 }) { amount } }`,
	)
	expect(written).toMatchObject({
		errors: [{ extensions: { code: 'ACCESS_DENIED' } }],
	})
	expect((await Balance.findMany({}, asMaster))[0]?.amount).toBe(10)
})
