// `creditsPlugin()` (D-462): the ledger alone, with no payment plugin. It
// guards the models its `defineBalance` and `defineCreditHistory` return,
// and holds the ledger `credits.grant` and `credits.spend` write.
import type { Logger, PluginOf, PluginTypes, UseOf } from 'ultimabase'
import { definePlugin } from 'ultimabase'
import manifest from '../package.json' with { type: 'json' }
import { findLedgers } from './found.ts'
import type { Deleted, Owned } from './guard.ts'
import { goneWith } from './guard.ts'
import { holdLedger } from './ledger.ts'
import type { LedgerRows } from './ledger.ts'

/** The credits plugin's types (D-57). */
export interface Credits extends PluginTypes {
	readonly name: 'credits'
	readonly errors: 'NOT_ENOUGH_CREDITS'
}

const methods = ['findMany', 'create', 'update', 'upsert']

const isRows = (queries: object): queries is LedgerRows =>
	methods.every((name) => typeof Reflect.get(queries, name) === 'function')

/** A model's queries, as the ledger sends them. */
export function ledgerRows(queries: object): LedgerRows {
	if (isRows(queries)) return queries
	throw new TypeError('A model’s queries were expected.')
}

type Guarded = {
	readonly models: readonly Owned[]
	readonly logger: Logger
}

let guarded: Guarded | undefined
let release: (() => void) | undefined

/** A ledger row goes with its owner, and alone only by Master (D-425). */
async function deleted(facts: Deleted): Promise<void> {
	if (guarded === undefined) return
	await goneWith(facts, guarded.models, guarded.logger)
}

const definition = definePlugin<Credits>({
	name: 'credits',
	manifest,
	hooks: { afterDelete: deleted },
	start: ({ models, logger }) => {
		const ledgers = findLedgers(models)
		guarded = {
			models: Object.values(ledgers ?? {}).map(({ model, owner }) => ({
				name: model.schema.name,
				payer: { name: owner.schema.name, queries: owner.queries },
			})),
			logger,
		}
		if (ledgers === undefined) return
		release = holdLedger({
			balance: { queries: ledgerRows(ledgers.balance.model.queries) },
			history: { queries: ledgerRows(ledgers.history.model.queries) },
		})
	},
	stop: () => {
		release?.()
		release = undefined
		guarded = undefined
	},
})

/** The ledger alone: credits granted and spent by the application (D-462). */
export const creditsPlugin: PluginOf<Credits> = definition.plugin
/** The plugin's entry in a ledger model's `use`, which `define*` adds. */
export const creditsUse: UseOf<Credits> = definition.use
