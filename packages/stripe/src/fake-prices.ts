// The fake account's prices in their currencies (D-471): what a Checkout
// refuses, and what it bills.
import { isCurrency } from './amounts.ts'
import type { StripePrice } from './gateway.ts'

/** A price in the currency a Checkout is paid in. */
export type Priced = StripePrice & { readonly amount: number }

/** Refuses a Checkout in a currency its price lacks, as Stripe does. */
export function checkCurrency(
	price: StripePrice,
	currency: string | null,
): void {
	if (currency === null || currency === price.currency) return
	if (!Object.hasOwn(price.others ?? {}, currency)) {
		throw new Error(`The price ${price.id} has no amount in ${currency}.`)
	}
}

/** `price` in `currency` when it has it, else in its default one, as Stripe. */
export function pricedIn(
	price: StripePrice,
	currency: string = price.currency,
): Priced {
	if (!isCurrency(currency)) {
		throw new Error(`${String(currency)} is not a lowercase ISO code, as gbp.`)
	}
	const other = price.others?.[currency]
	return other === undefined
		? { ...price, amount: price.amount ?? 0 }
		: { ...price, currency, amount: other.amount ?? 0 }
}
