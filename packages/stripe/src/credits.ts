// Credits (D-374, D-377, D-462): a paid purchase or subscription invoice
// gives what it gives, once, and a full refund or a lost dispute takes it
// back, down to zero, by the ledger of `@ultimabase/credits`, which the
// application shares with its other plugins.
import type { CreditAmount } from '@ultimabase/credits'
import {
	grantAs,
	settleCredits as settle,
	spendAs,
} from '@ultimabase/credits/internal'
import { runningOf } from './running.ts'

export { movesOf, totals } from '@ultimabase/credits/internal'

type Owner = { readonly id: string }
type Amounts = CreditAmount | readonly CreditAmount[]

/** A paid payment or invoice, as its credits read it. */
export interface Paid {
	readonly id: string
	readonly amount: number
	readonly refunded: number
	readonly disputeLost: boolean
}

/** Whether a full refund or a lost dispute takes its credits back. */
export const lost = (paid: Paid): boolean =>
	// A free invoice, after a full coupon, is never refunded.
	paid.disputeLost || (paid.amount > 0 && paid.refunded >= paid.amount)

/**
 * Adds to each of the owner's balances without a payment, in the caller's
 * transaction when it has one (D-377 point 1).
 */
export const grant = (
	owner: Owner,
	credits: Amounts,
	options: { readonly reason: string },
): Promise<void> => grantAs('stripe.grant', owner, credits, options)

/**
 * Lowers each of the owner's balances, in the caller's transaction when it
 * has one; `NOT_ENOUGH_CREDITS` when one would fall below zero, with
 * nothing changed (D-374 point 2).
 */
export const spend = (
	owner: Owner,
	credits: Amounts,
	options: { readonly reason: string },
): Promise<void> => spendAs('stripe.spend', owner, credits, options)

/**
 * Gives the credits a paid payment or invoice gives, once, and takes back
 * what it gave once it is lost (D-374, D-377 point 4).
 */
export async function settleCredits(
	owner: string,
	paid: Paid,
	sums: ReadonlyMap<string, number>,
	reason: 'purchase' | 'subscription',
): Promise<void> {
	const { logger } = runningOf('stripe')
	await settle(logger, owner, { id: paid.id, lost: lost(paid) }, sums, reason)
}
