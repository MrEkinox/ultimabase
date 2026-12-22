// `creditsPlugin()` (D-462): the ledger alone, with no payment plugin. It
// guards the models its `defineBalance` and `defineCreditHistory` return,
// and holds the ledger `credits.grant` and `credits.spend` write.
import type { Caller, PluginOf, PluginTypes, UseOf } from 'ultimabase'
import { definePlugin, isMaster, master, PublicError } from 'ultimabase'
import manifest from '../package.json' with { type: 'json' }
import type { FoundLedger } from './found.ts'
import { findLedgers } from './found.ts'
import { holdLedger } from './ledger.ts'
import type { LedgerRows } from './ledger.ts'

/** The credits plugin's types (D-57). */
export interface Credits extends PluginTypes {
	readonly name: 'credits'
	readonly errors: 'NOT_ENOUGH_CREDITS'
}

const methods = [
	'findMany',
	'create',
	'update',
	'upsert',
	'updateManyAndReturn',
]

const isRows = (queries: object): queries is LedgerRows =>
	methods.every((name) => typeof Reflect.get(queries, name) === 'function')

/** A model's queries, as the ledger sends them. */
export function ledgerRows(queries: object): LedgerRows {
	if (isRows(queries)) return queries
	throw new TypeError('A model’s queries were expected.')
}

type Guarded = {
	readonly found: readonly FoundLedger[]
	readonly logger: { warn(bindings: object, message: string): void }
}

let guarded: Guarded | undefined
let release: (() => void) | undefined

/** Refuses a write to a ledger model, and logs it (D-425). */
function refuse(caller: Caller, name: string, operation: string): never {
	const details = { model: name, operation }
	const callerId = caller.kind === 'user' ? caller.user.id : null
	const message = `${name} ${operation} refused.`
	guarded?.logger.warn({ ...details, callerId }, message)
	throw new PublicError('ACCESS_DENIED', message, { details })
}

/**
 * A ledger row goes with its owner, whoever deletes the owner, and alone
 * only by Master (D-425). The hook runs in the delete's transaction after
 * its one write: an owner still stored means the row went alone, and the
 * refusal rolls the delete back.
 */
async function deleted(facts: {
	readonly caller: Caller
	readonly name: string
	readonly record: object
}): Promise<void> {
	const { caller, name, record } = facts
	if (isMaster(caller)) return
	const found = guarded?.found.find(({ model }) => model.schema.name === name)
	// The row holds its owner as `{ id }`.
	const owner: unknown = Reflect.get(Object(Reflect.get(record, 'owner')), 'id')
	if (found === undefined || typeof owner !== 'string') return
	const where = { id: owner }
	const kept = await found.owner.queries.findUnique({ where }, { as: master })
	if (kept !== null) refuse(caller, name, 'delete')
}

const definition = definePlugin<Credits>({
	name: 'credits',
	manifest,
	hooks: { afterDelete: deleted },
	start: ({ models, logger }) => {
		const ledgers = findLedgers(models)
		guarded = {
			found: ledgers === undefined ? [] : [ledgers.balance, ledgers.history],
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
