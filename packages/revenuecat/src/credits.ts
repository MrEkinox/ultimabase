// `revenueCat.grant` and `revenueCat.spend` (D-462): the ledger of
// `@ultimabase/credits`, which the application shares with its other
// payment plugins, as `stripe.grant` and `stripe.spend`.
import type { CreditAmount } from '@ultimabase/credits'
import { grantAs, spendAs } from '@ultimabase/credits/internal'

type Owner = { readonly id: string }
type Amounts = CreditAmount | readonly CreditAmount[]

/**
 * Adds to each of the owner's balances without a payment, in the caller's
 * transaction when it has one (D-377 point 1).
 */
export const grant = (
	owner: Owner,
	credits: Amounts,
	options: { readonly reason: string },
): Promise<void> => grantAs('revenueCat.grant', owner, credits, options)

/**
 * Lowers each of the owner's balances, in the caller's transaction when it
 * has one; `NOT_ENOUGH_CREDITS` when one would fall below zero, with
 * nothing changed (D-374 point 2).
 */
export const spend = (
	owner: Owner,
	credits: Amounts,
	options: { readonly reason: string },
): Promise<void> => spendAs('revenueCat.spend', owner, credits, options)
