// The ledger models the application declared, whichever package's
// `defineBalance` and `defineCreditHistory` returned them (D-462): each
// payment plugin and `creditsPlugin` find the same ones at start.
import type { LedgerKind } from './fields.ts'

/** What a ledger model was declared with. */
export interface LedgerDeclared {
	readonly kind: LedgerKind
	/** Its owner's model: `() => User`. */
	readonly owner: () => object
}

/** Each ledger model, by its queries. */
export const ledgerModels: WeakMap<object, LedgerDeclared> = new WeakMap()
