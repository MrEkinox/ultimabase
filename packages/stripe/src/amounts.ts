// The amounts of a catalog's prices in their currencies (D-471): a number is
// an amount in the application's default currency, an object holds one per
// currency. At Stripe they are one price, and its `currency_options`.
import { Refused } from 'ultimabase'
import type { Product } from './product.ts'

/** An amount in the default currency, or one per currency, in lowercase. */
export type Amount = number | Readonly<Record<string, number>>

/** Refuses an amount that is not a positive integer. */
export function checkAmount(where: string, amount: unknown): void {
	if (!Number.isSafeInteger(amount) || Number(amount) <= 0) {
		throw new Refused(
			`${where}: the amount ${String(amount)} is not a positive integer, in the currency's smallest unit.`,
		)
	}
}

/** Whether `value` is a currency as Stripe writes it. */
export const isCurrency = (value: unknown): value is string =>
	typeof value === 'string' && /^[a-z]{3}$/u.test(value)

/** Refuses a price's amount: not a positive integer, or a bad currency. */
export function checkAmounts(where: string, amount: unknown): void {
	if (typeof amount !== 'object' || amount === null) {
		checkAmount(where, amount)
		return
	}
	for (const [currency, value] of Object.entries(amount)) {
		if (!isCurrency(currency)) {
			throw new Refused(
				`${where}: the currency ${String(currency)} is not a lowercase ISO code, as eur.`,
			)
		}
		checkAmount(`${where} in ${currency}`, value)
	}
}

/** The amount in each currency; a number is one in `currency`. */
export const amountsOf = (
	amount: Amount,
	currency: string,
): Readonly<Record<string, number>> =>
	typeof amount === 'number' ? { [currency]: amount } : amount

/** The amount in `asked`, else in the default `currency`, with its currency. */
export const amountIn = (
	amount: Amount,
	asked: string,
	currency: string,
): { readonly amount: number; readonly currency: string } => {
	const amounts = amountsOf(amount, currency)
	const found = amounts[asked]
	return found === undefined
		? // `checkCurrencies` refused an amount without the default currency.
			{ amount: amounts[currency] ?? 0, currency }
		: { amount: found, currency: asked }
}

/** A price, by the name it has in a message. */
interface NamedPrice {
	readonly name: string
	readonly amount: Amount
	readonly recurring: boolean
}

const pricesOf = (products: readonly Product<Amount>[]): NamedPrice[] =>
	products.flatMap((product): NamedPrice[] =>
		'prices' in product
			? Object.entries(product.prices).map(([name, { amount }]) => ({
					name: `${product.key}.${name}`,
					amount,
					recurring: true,
				}))
			: [{ name: product.key, amount: product.price.amount, recurring: false }],
	)

/** Every currency a price of the catalog has. */
export const currenciesOf = (
	products: readonly Product<Amount>[],
	currency: string,
): ReadonlySet<string> =>
	new Set([
		currency,
		...pricesOf(products).flatMap(({ amount }) =>
			Object.keys(amountsOf(amount, currency)),
		),
	])

/**
 * Refuses a price without the default currency, and a subscription's without
 * one another subscription has: the portal moves a payer between them.
 */
export function checkCurrencies(
	caller: string,
	products: readonly Product<Amount>[],
	currency: string,
): void {
	const prices = pricesOf(products).map((price) => ({
		...price,
		in: Object.keys(amountsOf(price.amount, currency)),
	}))
	for (const price of prices) {
		if (!price.in.includes(currency)) {
			throw new Refused(
				`${caller}: ${price.name} has no amount in ${currency}, the default currency.`,
			)
		}
	}
	const recurring = prices.filter((price) => price.recurring)
	for (const price of recurring) {
		for (const other of recurring) {
			const missing = other.in.find((code) => !price.in.includes(code))
			if (missing !== undefined) {
				throw new Refused(
					`${caller}: ${price.name} has no amount in ${missing}, which ${other.name} has: give every subscription price the same currencies.`,
				)
			}
		}
	}
}
