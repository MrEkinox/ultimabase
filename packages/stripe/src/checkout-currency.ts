// The currency a Checkout opens in (D-471 point 5): the one asked for, the
// one of the payer's live subscription, or `null`, which leaves Stripe to
// pick the payer's own among the price's.
import { PublicError } from 'ultimabase'
import type { Amount } from './amounts.ts'
import { amountIn, currenciesOf } from './amounts.ts'
import type { StripeSubscription } from './billing-gateway.ts'
import type { Catalog } from './catalog.ts'

type Sold = Pick<Catalog, 'products' | 'currency'>

/** Refuses a currency no product of the catalog is sold in. */
export function checkSold(
	{ products, currency }: Sold,
	asked: string | undefined,
): void {
	if (asked === undefined || currenciesOf(products, currency).has(asked)) return
	throw new PublicError(
		'CURRENCY_NOT_SOLD',
		'Nothing is sold in this currency.',
	)
}

/** Whether the catalog is sold in several currencies. */
export const severalCurrencies = ({ products, currency }: Sold): boolean =>
	currenciesOf(products, currency).size > 1

/**
 * The currency of a Checkout of `amount`. `live` is the subscription a payer
 * who takes another one has: Stripe takes one currency for all of them.
 */
export function checkoutCurrency(
	{ currency }: Sold,
	amount: Amount,
	asked: string | undefined,
	live: StripeSubscription | undefined,
): string | null {
	const sold = (wanted: string): string =>
		amountIn(amount, wanted, currency).currency
	if (live === undefined) return asked === undefined ? null : sold(asked)
	const held = live.currency ?? currency
	if ((asked ?? held) !== held || sold(held) !== held) {
		throw new PublicError(
			'CURRENCY_MISMATCH',
			'The payer already has a subscription in another currency.',
		)
	}
	return held
}
