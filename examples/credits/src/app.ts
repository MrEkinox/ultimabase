// The application: the ledger with no payment plugin, its balances read
// over GraphQL.
import { creditsPlugin } from '@ultimabase/credits'
import { graphqlPlugin } from '@ultimabase/graphql'
import { httpPlugin } from '@ultimabase/http'
import { defineApp, memory } from 'ultimabase'
import { Balance, CreditHistory, Player } from './models.ts'

//#region app
export const app = defineApp({
	// Kept in memory, so the example needs no database.
	database: memory(),
	// Listens on PORT, or 3000.
	plugins: [httpPlugin(), graphqlPlugin(), creditsPlugin()],
	models: [Player, Balance, CreditHistory],
})
//#endregion
