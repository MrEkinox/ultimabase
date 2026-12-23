// What a payment cost, read from its events (D-465 point 5), and the credits
// a subscription's payments give and a refund takes back (point 6).
import type { CustomerEvent, Environment } from './api.ts'

/** A payment's amount in its currency's smallest unit, and its currency. */
export interface Paid {
	readonly amount: number
	readonly currency: string
}

/** The digits after the point of `currency`, or null for one Intl lacks. */
export function digitsOf(currency: string): number | null {
	try {
		const format = new Intl.NumberFormat('en', { style: 'currency', currency })
		return format.resolvedOptions().maximumFractionDigits ?? null
	} catch {
		return null
	}
}

/** The event's amount in the payer's currency, as an integer. */
export function paidOf(event: CustomerEvent): Paid | null {
	const { price_in_purchased_currency: price, currency } = event.body
	if (typeof price !== 'number' || typeof currency !== 'string') return null
	const code = currency.toUpperCase()
	const digits = digitsOf(code)
	if (digits === null) return null
	return { amount: Math.round(price * 10 ** digits), currency: code }
}

/**
 * The events a payment makes, which give a subscription's credits. A
 * `PRODUCT_CHANGE` only informs, of the product left: the change's payment
 * comes as a `RENEWAL` or an `INITIAL_PURCHASE`.
 */
const payments = new Set(['INITIAL_PURCHASE', 'RENEWAL'])

/** The events that name what a transaction cost: the others say 0. */
const charges = new Set([...payments, 'NON_RENEWING_PURCHASE'])

/**
 * The event's price: in USD, or in the payer's currency when RevenueCat
 * could not convert it, its sign the same. Null when it has neither.
 */
const priceOf = ({ body }: CustomerEvent): number | null =>
	body.price ?? body.price_in_purchased_currency ?? null

/**
 * Whether the event is a payment: a positive price, a trial's is 0. One
 * with no price is paid unless it is a trial: a store charged it.
 */
export function isPayment(event: CustomerEvent): boolean {
	if (!payments.has(event.type)) return false
	const price = priceOf(event)
	return price === null ? event.body.period_type !== 'TRIAL' : price > 0
}

/** Whether the event refunds its transaction: support's negative price. */
export const isRefund = (event: CustomerEvent): boolean =>
	event.type === 'CANCELLATION' &&
	event.body.cancel_reason === 'CUSTOMER_SUPPORT' &&
	(priceOf(event) ?? 0) < 0

/** Whether the event reverses its transaction's refund (D-466). */
export const isReversal = (event: CustomerEvent): boolean =>
	event.type === 'REFUND_REVERSED'

/** The events of one environment, oldest first, with their payments. */
export interface Read {
	readonly environment: Environment
	readonly events: readonly CustomerEvent[]
}

/** Each payment event's amount, by its transaction. */
export function byTransaction(read: readonly Read[]): Map<string, Paid> {
	const found = new Map<string, Paid>()
	for (const { events } of read) {
		for (const event of events) {
			const transaction = event.body.transaction_id
			const paid = charges.has(event.type) ? paidOf(event) : null
			if (typeof transaction === 'string' && paid !== null) {
				found.set(transaction, paid)
			}
		}
	}
	return found
}

/**
 * The newest payment of a store product in a store and an environment,
 * for a subscription whose own transaction no event names. A payment made
 * after the subscription ended is another subscription's.
 */
export function newestOf(
	read: readonly Read[],
	environment: Environment,
	store: string,
	storeProduct: string,
	endsAt: number | null,
): Paid | null {
	const events = read.find((one) => one.environment === environment)?.events
	let found: Paid | null = null
	for (const event of events ?? []) {
		const { body } = event
		if (
			payments.has(event.type) &&
			body.product_id === storeProduct &&
			body.store?.toLowerCase() === store.toLowerCase() &&
			(endsAt === null || (body.purchased_at_ms ?? endsAt) <= endsAt)
		) {
			found = paidOf(event) ?? found
		}
	}
	return found
}
