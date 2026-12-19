// The ledger models among the application's, as each package that runs the
// ledger finds them at start (D-374, D-377 point 2, D-425, D-462).
import type { ExposedModel } from 'ultimabase'
import { Refused } from 'ultimabase'
import type { LedgerKind } from './fields.ts'
import { ledgerModels } from './registry.ts'

/** A ledger model, with its owner's. */
export interface FoundLedger {
	readonly model: ExposedModel
	readonly owner: ExposedModel
}

const entries = {
	balance: 'defineBalance',
	history: 'defineCreditHistory',
} as const

/**
 * The application's one model of `kind`, whichever package defined it;
 * refused when it has two, or a write rule of its own.
 */
export function findLedger(
	models: readonly ExposedModel[],
	kind: LedgerKind,
): FoundLedger | undefined {
	const own = models.flatMap((model) => {
		const declared = ledgerModels.get(model.queries)
		return declared?.kind === kind ? [{ model, declared }] : []
	})
	const [first, second] = own
	if (second !== undefined) {
		throw new Refused(
			`models lists two models ${entries[kind]} returned: an application has one.`,
		)
	}
	if (first === undefined) return undefined
	const { schema, writeRules } = first.model
	if (writeRules.some((operation) => operation !== 'delete')) {
		throw new Refused(
			`${schema.name}: only grant, spend and the payment plugins write it, so its access has no create, update or write rule, as { read: … }.`,
		)
	}
	const target = first.declared.owner()
	const owner = models.find(({ queries }) => queries === target)
	// The kernel refuses a relation to a model the application lacks.
	if (owner === undefined)
		throw new TypeError(`${schema.name}'s owner is unknown.`)
	return { model: first.model, owner }
}

/**
 * The application's balance and history, which come together and have one
 * owner (D-377 point 2); `undefined` without balances.
 */
export function findLedgers(
	models: readonly ExposedModel[],
):
	{ readonly balance: FoundLedger; readonly history: FoundLedger } | undefined {
	const balance = findLedger(models, 'balance')
	const history = findLedger(models, 'history')
	if (balance === undefined) return undefined
	if (history === undefined) {
		throw new Refused(
			`${balance.model.schema.name} needs its history: declare it with defineCreditHistory.`,
		)
	}
	if (history.owner !== balance.owner) {
		throw new Refused(
			`${balance.model.schema.name}'s owner and ${history.model.schema.name}'s owner are one model.`,
		)
	}
	return { balance, history }
}
