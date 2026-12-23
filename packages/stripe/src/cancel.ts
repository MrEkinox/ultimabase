// `stripe.cancelAtPeriodEnd` (D-415): the server ends a payer's
// subscriptions at the end of their current period, with no refund, as a
// ban does. It reads what Stripe holds, so a row the webhook has not synced
// yet changes nothing, then writes the rows at once, as `syncCheckout` does.
import { PublicError } from 'ultimabase'
import { liveStatuses } from './billing-gateway.ts'
import { payerRow } from './customer.ts'
import { M, StripeCustomer } from './models.ts'
import type { Billing } from './running.ts'
import { runningOf, stripeOf } from './running.ts'
import { syncCustomer } from './sync.ts'

const entry = 'stripe.cancelAtPeriodEnd'

/** What `stripe.cancelAtPeriodEnd` takes besides the payer. */
export interface CancelOptions {
	/** A subscription row's id: that one only, of the payer's. */
	readonly subscription?: string
}

/** The Stripe id of the payer's subscription row `id`, or `NOT_FOUND`. */
async function namedOf(
	model: Billing,
	payer: string,
	id: string,
): Promise<string> {
	const where = { id, payer: { is: { id: payer } } }
	const [row] = await model.queries.findMany({ where, take: 1 }, M)
	if (row !== undefined) return String(row['stripeId'])
	throw new PublicError(
		'NOT_FOUND',
		`No ${model.name} of the payer matches subscription.`,
		{ details: { model: model.name } },
	)
}

/**
 * Ends the payer's live subscriptions, or the one `subscription` names, at
 * the end of their current period, with no refund. A subscription already
 * ending, or a payer with none, changes nothing.
 */
export async function cancelAtPeriodEnd(
	payer: { readonly id: string },
	options: CancelOptions = {},
): Promise<void> {
	const running = runningOf(entry)
	const { gateway } = stripeOf(entry)
	const model = running.subscription
	if (model === undefined) {
		throw new Error(`${entry} needs a model defineSubscription returned.`)
	}
	await payerRow(model.payer, payer.id)
	const named =
		options.subscription === undefined
			? undefined
			: await namedOf(model, payer.id, options.subscription)
	const where = { model: model.payer.name, payer: payer.id }
	const customer = await StripeCustomer.findUnique({ where }, M)
	if (customer?.stripeId == null) return
	const { subscriptions } = await gateway.readCustomer(customer.stripeId, {
		payments: false,
	})
	const renewing = subscriptions.filter(
		(one) =>
			liveStatuses.includes(one.status) &&
			(one.cancelAt === null || one.cancelAt > one.currentPeriodEnd) &&
			(named === undefined || one.id === named),
	)
	for (const one of renewing) await gateway.cancelAtPeriodEnd(one.id)
	if (renewing.length > 0) await syncCustomer(customer.id)
}
