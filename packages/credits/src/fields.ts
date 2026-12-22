// The fields `defineBalance` and `defineCreditHistory` add to the
// application's own (D-374, D-377), whichever package defines them (D-462).
import type {
	Field,
	FieldBuilders,
	IndexShape,
	One,
	ScalarOptions,
} from 'ultimabase'

type Text = Field<string, ScalarOptions<string>>
type Int = Field<number, { readonly integer: true }>
type OwnerOf<P> = One<P, { readonly onDelete: 'cascade' }>

/** The two models of the ledger. */
export type LedgerKind = 'balance' | 'history'

/** The fields `defineBalance` adds. */
export type BalanceFields<P> = {
	readonly owner: OwnerOf<P>
	/** The credit's key (D-372). */
	readonly credit: Text
	/** Never below zero. */
	readonly amount: Int
}

/** The fields `defineCreditHistory` adds: one move of credits (D-377). */
export type CreditHistoryFields<P> = {
	readonly owner: OwnerOf<P>
	readonly credit: Text
	/** Positive when given, negative when spent or taken back. */
	readonly change: Int
	/** `purchase`, `subscription`, `refund`, `restored`, or the application's own. */
	readonly reason: Text
	/** The payment that moved it: a Stripe payment or invoice, a store's transaction. */
	readonly payment: Field<string | null, { readonly optional: true }>
}

/** The fields a ledger model of `kind` adds. */
export function ledgerFields(
	f: FieldBuilders<never>,
	kind: LedgerKind,
	owner: () => object,
): object {
	const ref = f.one(owner, { onDelete: 'cascade' })
	if (kind === 'history') {
		return {
			owner: ref,
			credit: f.string(),
			change: f.number({ integer: true }),
			reason: f.string(),
			payment: f.string({ optional: true }),
		}
	}
	return { owner: ref, credit: f.string(), amount: f.number({ integer: true }) }
}

const purchase = { reason: 'purchase' }
const subscription = { reason: 'subscription' }

/** The indexes the ledger's queries need. */
export const ledgerIndexes = (kind: LedgerKind): readonly IndexShape[] =>
	kind === 'balance'
		? [{ fields: ['owner', 'credit'], unique: true }]
		: [
				// A payment's moves are looked up by it.
				{ fields: ['payment'] },
				// It gives each credit once, whatever lock its sync holds (D-467).
				{ fields: ['payment', 'credit'], unique: true, where: purchase },
				{ fields: ['payment', 'credit'], unique: true, where: subscription },
			]
