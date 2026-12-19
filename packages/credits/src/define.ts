// The typed `defineBalance` and `defineCreditHistory` (D-374, D-377, D-462):
// each package that guards the ledger gives its own, with its entry first
// in the model's `use`; the fields, the indexes and the tables are the same.
import type {
	FieldShapes,
	IndexShape,
	ModelFields,
	ModelIndexes,
	ModelOf,
	ModelUse,
	PluginTypes,
} from 'ultimabase'
import type { BalanceFields, CreditHistoryFields } from './fields.ts'
import type { LooseLedger, Uses } from './ledger-model.ts'
import { ledgerModel } from './ledger-model.ts'

type Entry = ModelUse<string, PluginTypes>
type With<W extends Entry, U extends Uses> = readonly [W, ...U]

type Definition<W extends Entry, N, F, U extends Uses, X, A, P> = {
	readonly name: N
	/** The stored table's or collection's name (D-63). */
	readonly dbName?: string
	readonly owner: P
	readonly use?: U
	readonly indexes?: ModelIndexes<X, F & A, With<W, U>>
}
type Own<W extends Entry, F, U extends Uses> = {
	readonly fields: ModelFields<F, With<W, U>>
}

/** `defineBalance`, its model's `use` starting with `W`. */
export interface DefineBalance<W extends Entry> {
	/** The application's credit balances, with its own fields (D-374). */
	<
		const N extends string,
		const P extends () => object,
		const F extends FieldShapes,
		const U extends Uses = [],
		const X extends readonly IndexShape[] = [],
	>(
		definition: Definition<W, N, F, U, X, BalanceFields<P>, P> & Own<W, F, U>,
	): ModelOf<N, F & BalanceFields<P>, With<W, U>, X>
	/** The application's credit balances (D-374). */
	<
		const N extends string,
		const P extends () => object,
		const U extends Uses = [],
		const X extends readonly IndexShape[] = [],
	>(
		definition: Definition<W, N, {}, U, X, BalanceFields<P>, P>,
	): ModelOf<N, BalanceFields<P>, With<W, U>, X>
}

/** `defineCreditHistory`, its model's `use` starting with `W`. */
export interface DefineCreditHistory<W extends Entry> {
	/** The application's history of credits, with its own fields (D-377). */
	<
		const N extends string,
		const P extends () => object,
		const F extends FieldShapes,
		const U extends Uses = [],
		const X extends readonly IndexShape[] = [],
	>(
		definition: Definition<W, N, F, U, X, CreditHistoryFields<P>, P> &
			Own<W, F, U>,
	): ModelOf<N, F & CreditHistoryFields<P>, With<W, U>, X>
	/** The application's history of credits: each move, given or spent (D-377). */
	<
		const N extends string,
		const P extends () => object,
		const U extends Uses = [],
		const X extends readonly IndexShape[] = [],
	>(
		definition: Definition<W, N, {}, U, X, CreditHistoryFields<P>, P>,
	): ModelOf<N, CreditHistoryFields<P>, With<W, U>, X>
}

/** What a package gives to define the ledger's models under its entry. */
export interface LedgerDefiners<W extends Entry> {
	readonly defineBalance: DefineBalance<W>
	readonly defineCreditHistory: DefineCreditHistory<W>
}

/**
 * The ledger's definers under `use`, read when a model is defined; `around`
 * wraps each `defineModel`, for a plugin whose hooks depend on the model.
 */
export function ledgerDefiners<W extends Entry>(
	use: () => W,
	around?: (kind: 'balance' | 'history', define: () => object) => object,
): LedgerDefiners<W> {
	const wrap = (kind: 'balance' | 'history') =>
		around === undefined
			? undefined
			: (define: () => object) => around(kind, define)
	const balance = (definition: LooseLedger): object =>
		ledgerModel('balance', definition, use(), wrap('balance'))
	const history = (definition: LooseLedger): object =>
		ledgerModel('history', definition, use(), wrap('history'))
	return {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the overloads type what the developer writes; the model is built from its definition, read loosely.
		defineBalance: balance as unknown as DefineBalance<W>,
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as above.
		defineCreditHistory: history as unknown as DefineCreditHistory<W>,
	}
}
