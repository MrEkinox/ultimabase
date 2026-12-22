// @ultimabase/credits (D-462): credits in the application's own models,
// granted and spent in its transactions, alone or given by a payment plugin.
import type { CreditAmount } from './credit.ts'
import type { LedgerDefiners } from './define.ts'
import { ledgerDefiners } from './define.ts'
import { grantAs, spendAs } from './ledger.ts'
import type { Credits } from './plugin.ts'
import { creditsUse } from './plugin.ts'
import type { ModelUse } from 'ultimabase'

export type { Credit, CreditAmount } from './credit.ts'
export { defineCredit } from './credit.ts'
export type { DefineBalance, DefineCreditHistory } from './define.ts'
export type { BalanceFields, CreditHistoryFields } from './fields.ts'
export type { Credits } from './plugin.ts'
export { creditsPlugin } from './plugin.ts'

type Owner = { readonly id: string }
type Amounts = CreditAmount | readonly CreditAmount[]

/** Grants and spends credits, in the caller's transaction (D-374, D-377). */
export interface CreditsCalls {
	/**
	 * Adds to the owner's balances without a payment: a gift, a reward.
	 *
	 * ```ts
	 * await credits.grant(user, gems(10), { reason: 'daily' })
	 * ```
	 */
	grant(
		owner: Owner,
		credits: Amounts,
		options: { readonly reason: string },
	): Promise<void>
	/**
	 * Lowers the owner's balances; `NOT_ENOUGH_CREDITS` when one would fall
	 * below zero, with nothing changed.
	 *
	 * ```ts
	 * await credits.spend(user, gems(100), { reason: 'boost' })
	 * ```
	 */
	spend(
		owner: Owner,
		credits: Amounts,
		options: { readonly reason: string },
	): Promise<void>
}

/** The ledger's calls; `stripe.spend` and `revenueCat.spend` are the same. */
export const credits: CreditsCalls = {
	grant: (owner, amounts, options) =>
		grantAs('credits.grant', owner, amounts, options),
	spend: (owner, amounts, options) =>
		spendAs('credits.spend', owner, amounts, options),
}

const definers: LedgerDefiners<ModelUse<'credits', Credits>> = ledgerDefiners(
	() => creditsUse(),
)

/** The application's credit balances (D-374), guarded by `creditsPlugin`. */
export const defineBalance: LedgerDefiners<
	ModelUse<'credits', Credits>
>['defineBalance'] = definers.defineBalance
/** The application's history of credits (D-377), guarded by `creditsPlugin`. */
export const defineCreditHistory: LedgerDefiners<
	ModelUse<'credits', Credits>
>['defineCreditHistory'] = definers.defineCreditHistory
