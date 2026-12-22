// What a customer holds at Stripe, read for its sync: its subscriptions,
// the one-time payments the plugin opened, its Checkouts a full discount
// made free, and its subscriptions' paid invoices.
import type { Stripe } from 'stripe'
import type {
	CustomerState,
	StripePayment,
	StripeSubscription,
} from './billing-gateway.ts'
import { managedBy } from './gateway.ts'
import { all, dateOf, keysOf, maybeDate, refOf } from './sdk-common.ts'
import { invoicesOf } from './sdk-invoices.ts'

/** A subscription's next phase: after the one Stripe's time has begun. */
async function scheduledOf(
	client: Stripe,
	schedule: Stripe.Subscription['schedule'],
): Promise<StripeSubscription['scheduled']> {
	if (schedule === null || typeof schedule === 'string') return null
	const after = schedule.current_phase?.start_date ?? Date.now() / 1000
	const next = schedule.phases.find(({ start_date }) => start_date > after)
	const item = next?.items[0]
	if (next === undefined || item === undefined) return null
	const price =
		typeof item.price === 'string'
			? await client.prices.retrieve(item.price)
			: item.price
	return { ...keysOf(price), at: dateOf(next.start_date) }
}

/** What a price asks in a currency, in its smallest unit. */
type AmountOf = (price: Stripe.Price, currency: string) => Promise<number>

/**
 * Reads amounts through `client`. A price states its default currency's; its
 * others take a request, one a price, and one it lacks throws: a wrong
 * amount is never written (D-471 point 8).
 */
const amountsOf = (client: Stripe): AmountOf => {
	const read = new Map<string, Promise<Stripe.Price>>()
	return async (price, currency) => {
		if (price.currency === currency) return price.unit_amount ?? 0
		const { id } = price
		const expanded =
			read.get(id) ??
			client.prices.retrieve(id, { expand: ['currency_options'] })
		read.set(id, expanded)
		const option = (await expanded).currency_options?.[currency]
		if (option === undefined) {
			throw new Error(`The Stripe price ${id} states no amount in ${currency}.`)
		}
		return option.unit_amount ?? 0
	}
}

async function subscriptionOf(
	client: Stripe,
	subscription: Stripe.Subscription,
	amountOf: AmountOf,
): Promise<StripeSubscription> {
	const item = subscription.items.data[0]
	const quantity = item?.quantity ?? 1
	const recurring = item?.price.recurring
	const cancelAt =
		subscription.cancel_at ??
		(subscription.cancel_at_period_end
			? (item?.current_period_end ?? null)
			: null)
	return {
		id: subscription.id,
		customerId: refOf(subscription.customer) ?? '',
		priceId: item?.price.id ?? null,
		...(item === undefined
			? { product: null, price: null }
			: keysOf(item.price)),
		status: subscription.status,
		quantity,
		amount:
			item === undefined
				? 0
				: (await amountOf(item.price, subscription.currency)) * quantity,
		currency: subscription.currency,
		every: recurring?.interval ?? 'month',
		everyCount: recurring?.interval_count ?? 1,
		currentPeriodEnd: dateOf(
			item?.current_period_end ?? subscription.start_date,
		),
		cancelAt: maybeDate(cancelAt),
		canceledAt: maybeDate(subscription.canceled_at),
		trialEnd: maybeDate(subscription.trial_end),
		startedAt: dateOf(subscription.start_date),
		scheduled: await scheduledOf(client, subscription.schedule),
		card:
			subscription.metadata['managedBy'] === managedBy
				? refOf(subscription.default_payment_method)
				: null,
	}
}

/** The quantity a Checkout wrote to its payment, one when it wrote none. */
const quantityOf = (value: string | undefined): number => {
	const quantity = Number(value)
	return Number.isSafeInteger(quantity) && quantity > 0 ? quantity : 1
}

async function paymentOf(
	client: Stripe,
	intent: Stripe.PaymentIntent,
): Promise<StripePayment> {
	const charge =
		intent.latest_charge === null || typeof intent.latest_charge === 'string'
			? null
			: intent.latest_charge
	const disputes =
		charge?.disputed === true
			? await all(client.disputes.list({ payment_intent: intent.id }))
			: []
	return {
		id: intent.id,
		customerId: refOf(intent.customer) ?? '',
		product: intent.metadata['product'] ?? null,
		quantity: quantityOf(intent.metadata['quantity']),
		amount: intent.amount_received,
		currency: intent.currency,
		refunded: charge?.amount_refunded ?? 0,
		disputeLost: disputes.some(({ status }) => status === 'lost'),
		paidAt: dateOf(intent.created),
		receiptUrl: charge?.receipt_url ?? null,
	}
}

/**
 * A Checkout of the plugin's that a full discount made free: Stripe makes
 * no payment for it, so it stands for one.
 */
const freeOf = (session: Stripe.Checkout.Session): StripePayment => ({
	id: session.id,
	customerId: refOf(session.customer) ?? '',
	product: session.metadata?.['product'] ?? null,
	quantity: quantityOf(session.metadata?.['quantity']),
	amount: 0,
	...(session.currency !== null && { currency: session.currency }),
	refunded: 0,
	disputeLost: false,
	paidAt: dateOf(session.created),
	receiptUrl: null,
})

const isFree = (session: Stripe.Checkout.Session): boolean =>
	session.mode === 'payment' &&
	session.payment_intent === null &&
	session.metadata?.['managedBy'] === managedBy

export const gone: CustomerState = {
	deleted: true,
	subscriptions: [],
	payments: [],
	invoices: [],
}

const day = 24 * 60 * 60

/**
 * What a customer holds; its invoices and free Checkouts, if asked; its
 * payments, unless asked not to.
 */
export async function stateOf(
	client: Stripe,
	id: string,
	asked: Readonly<Record<'invoices' | 'free' | 'payments', boolean>>,
): Promise<CustomerState> {
	const customer = await client.customers.retrieve(id)
	if (customer.deleted === true) return gone
	// A refund or a dispute comes within the year; a paid period, within its
	// own. An older payment keeps the state it was last synced with.
	const created = { gte: Math.floor(Date.now() / 1000) - 400 * day }
	const [subscriptions, intents, invoices, sessions] = await Promise.all([
		all(
			client.subscriptions.list({
				customer: id,
				status: 'all',
				limit: 100,
				expand: ['data.schedule'],
			}),
		),
		asked.payments
			? all(
					client.paymentIntents.list({
						customer: id,
						created,
						limit: 100,
						expand: ['data.latest_charge'],
					}),
				)
			: [],
		asked.invoices
			? all(
					client.invoices.list({
						customer: id,
						status: 'paid',
						created,
						limit: 100,
						expand: ['data.payments'],
					}),
				)
			: [],
		asked.free
			? all(
					client.checkout.sessions.list({
						customer: id,
						status: 'complete',
						created,
						limit: 100,
					}),
				)
			: [],
	])
	const succeeded = intents.filter(({ status }) => status === 'succeeded')
	const paid = await Promise.all(
		succeeded.map(async (one) => paymentOf(client, one)),
	)
	// The plugin's one-time payments; the others paid invoices.
	const opened = new Set(
		succeeded
			.filter(({ metadata }) => metadata['managedBy'] === managedBy)
			.map(({ id: intent }) => intent),
	)
	const amountOf = amountsOf(client)
	return {
		deleted: false,
		subscriptions: await Promise.all(
			subscriptions.map(async (one) => subscriptionOf(client, one, amountOf)),
		),
		payments: [
			...paid.filter((one) => opened.has(one.id)),
			...sessions.filter(isFree).map(freeOf),
		],
		invoices: await invoicesOf(
			client,
			invoices,
			new Map(paid.map((one) => [one.id, one])),
		),
	}
}
