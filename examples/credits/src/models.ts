// The players, their gems, and each move of gems.
//#region credit
import {
	defineBalance,
	defineCredit,
	defineCreditHistory,
} from '@ultimabase/credits'
import { graphql } from '@ultimabase/graphql'
import { allow, defineModel } from 'ultimabase'

// A kind of credit: `gems(10)` is ten gems.
export const gems = defineCredit({ key: 'gems' })
//#endregion

export const Player = defineModel({
	name: 'Player',
	use: [graphql()],
	fields: (f) => ({ name: f.string() }),
	// Clients read the players; only the server writes them.
}).with({ access: { read: allow.public } })

//#region models
// One balance per player and credit; deleting a player deletes them.
export const Balance = defineBalance({
	name: 'Balance',
	owner: () => Player,
	use: [graphql()],
	// Clients read every balance, as a leaderboard; no client writes one.
}).with({ access: { read: allow.public } })

// Each move: `change`, positive when given, negative when spent, and its
// `reason`. Not served: only the server reads it.
export const CreditHistory = defineCreditHistory({
	name: 'CreditHistory',
	owner: () => Player,
})
//#endregion
