// What the plugin asks Stripe's API to set right what went wrong (D-375):
// a payer's second subscription ended and refunded, a payment at risk
// refunded and its payer's subscriptions ended (D-388), and the customers
// that Stripe's events changed, for the hourly job to find what a lost
// webhook missed.
import { Stripe } from 'stripe'
import type {
	RecoveryGateway,
	Refunded,
	StripeRisk,
} from './billing-gateway.ts'
import { ownerOf } from './sdk-billing.ts'
import { all, guarded, refOf } from './sdk-common.ts'

/** The statuses Stripe no longer changes. */
const ended = new Set(['canceled', 'incomplete_expired'])

/** Whether Stripe refused a refund the payment no longer needs. */
const refundedAlready = (error: unknown): boolean =>
	error instanceof Stripe.errors.StripeInvalidRequestError &&
	(error.code === 'charge_already_refunded' || error.code === 'charge_disputed')

type Refundable =
	{ readonly payment_intent: string } | { readonly charge: string }

/**
 * Refunds a payment once, and says whether Stripe refunded it now: the key
 * makes a retried job refund once.
 */
async function refundOnce(
	client: Stripe,
	target: Refundable,
	key: string,
): Promise<boolean> {
	try {
		await client.refunds.create(target, { idempotencyKey: `refund-${key}` })
		return true
	} catch (error) {
		if (!refundedAlready(error)) throw error
		return false
	}
}

/**
 * Whether Stripe refunded a payment in full already, as a run before this
 * one did: within a day, Stripe answers its key again as if it refunded it
 * now (#386).
 */
async function refundedFully(
	client: Stripe,
	target: Refundable,
): Promise<boolean> {
	const charge =
		'charge' in target
			? await client.charges.retrieve(target.charge)
			: (
					await client.paymentIntents.retrieve(target.payment_intent, {
						expand: ['latest_charge'],
					})
				).latest_charge
	return typeof charge === 'object' && charge?.refunded === true
}

async function cancelAndRefund(client: Stripe, id: string): Promise<Refunded> {
	const subscription = await client.subscriptions.retrieve(id)
	const canceled = !ended.has(subscription.status)
	if (canceled) await client.subscriptions.cancel(id, { prorate: false })
	const invoice = refOf(subscription.latest_invoice)
	if (invoice === null) return { canceled, refunded: [] }
	const paid = await all(
		client.invoicePayments.list({ invoice, status: 'paid', limit: 100 }),
	)
	const refunded: string[] = []
	for (const { payment } of paid) {
		const intent = refOf(payment.payment_intent ?? null)
		const charge = refOf(payment.charge ?? null)
		const [target, key]: [Refundable, string] | [null, null] =
			intent !== null
				? [{ payment_intent: intent }, intent]
				: charge !== null
					? [{ charge }, charge]
					: [null, null]
		if (
			target !== null &&
			!(await refundedFully(client, target)) &&
			(await refundOnce(client, target, key))
		) {
			refunded.push(key)
		}
	}
	return { canceled, refunded }
}

/** The charge of an early fraud warning or a dispute (D-388). */
async function riskOf(
	client: Stripe,
	type: string,
	id: string,
): Promise<StripeRisk | null> {
	if (type === 'radar.early_fraud_warning') {
		const warning = await client.radar.earlyFraudWarnings.retrieve(id)
		const charge = refOf(warning.charge)
		return charge === null ? null : { charge, refundable: warning.actionable }
	}
	if (type !== 'dispute') return null
	const charge = refOf((await client.disputes.retrieve(id)).charge)
	return charge === null ? null : { charge, refundable: false }
}

async function cancelSubscriptions(
	client: Stripe,
	customer: string,
): Promise<readonly string[]> {
	const held = await all(
		client.subscriptions.list({ customer, status: 'all', limit: 100 }),
	)
	const live = held.filter(({ status }) => !ended.has(status))
	for (const { id } of live) {
		await client.subscriptions.cancel(id, { prorate: false })
	}
	return live.map(({ id }) => id)
}

/** The customer an event's object belongs to, from the event alone. */
async function ownerOfEvent(
	client: Stripe,
	event: Stripe.Event,
): Promise<string | null> {
	const object: unknown = event.data.object
	const kind: unknown = Reflect.get(Object(object), 'object')
	const id: unknown = Reflect.get(Object(object), 'id')
	if (kind === 'customer' && typeof id === 'string') return id
	const customer: unknown = Reflect.get(Object(object), 'customer')
	if (typeof customer === 'string') return customer
	const nested: unknown = Reflect.get(Object(customer), 'id')
	if (typeof nested === 'string') return nested
	// A dispute names its charge only.
	if (kind === 'dispute' && typeof id === 'string') {
		return refOf(await ownerOf(client, 'dispute', id))
	}
	return null
}

async function changedSince(
	client: Stripe,
	since: Date,
): Promise<ReadonlyMap<string, Date>> {
	const changed = new Map<string, Date>()
	const created = { gt: Math.floor(since.getTime() / 1000) }
	// Stripe lists its events for 30 days, the newest first.
	for await (const event of client.events.list({ created, limit: 100 })) {
		const customer = await ownerOfEvent(client, event)
		const at = new Date(event.created * 1000)
		const known = customer === null ? undefined : changed.get(customer)
		if (customer !== null && (known === undefined || known < at)) {
			changed.set(customer, at)
		}
	}
	return changed
}

/** The recovery gateway over Stripe's API. */
export const sdkRecovery = (client: Stripe): RecoveryGateway => ({
	cancelAndRefund: async (id) =>
		guarded(id, async () => cancelAndRefund(client, id)),
	changedSince: async (since) =>
		guarded('events', async () => changedSince(client, since)),
	riskOf: async (type, id) => guarded(id, async () => riskOf(client, type, id)),
	refundCharge: async (id) => {
		await guarded(id, async () => refundOnce(client, { charge: id }, id))
	},
	cancelSubscriptions: async (customerId) =>
		guarded(customerId, async () => cancelSubscriptions(client, customerId)),
})
