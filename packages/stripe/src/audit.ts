// The daily audit (D-379): it logs a balance that is not the sum of its
// history, and a payment Stripe took with no purchase. It never writes.
import type { RecurringJob } from '@ultimabase/jobs'
import { defineJob } from '@ultimabase/jobs'
import { auditBalances } from '@ultimabase/credits/internal'
import type { Logger } from 'ultimabase'
import type { BillingGateway, RecoveryGateway } from './billing-gateway.ts'
import { M, StripeCustomer } from './models.ts'
import type { Billing, Running } from './running.ts'
import { runningOf } from './running.ts'

const hour = 60 * 60 * 1000
/** The owners, or the customers, read at once. */
const page = 500
/** The oldest payment read: two runs overlap, so a skipped one loses none. */
const oldest = 48 * hour
/** The newest payment read: the hourly reconciliation heals it first. */
const newest = 2 * hour

/** Each balance is the sum of its history (D-379 point 2). */
async function auditLedger(running: Running, logger: Logger): Promise<void> {
	const { balance, history } = running
	if (balance === undefined || history === undefined) return
	await auditBalances({ balance, history, owner: balance.payer }, logger)
}

/** Each payment Stripe took has its purchase (D-379 point 3). */
async function auditPayments(
	gateway: BillingGateway & RecoveryGateway,
	purchase: Billing,
	running: Running,
	logger: Logger,
): Promise<void> {
	const now = Date.now()
	const changed = await gateway.changedSince(new Date(now - oldest))
	const ids = [...changed.keys()]
	for (let at = 0; at < ids.length; at += page) {
		const stripeId = { in: ids.slice(at, at + page) }
		const where = { stripeId, model: purchase.payer.name }
		for (const row of await StripeCustomer.findMany({ where }, M)) {
			if (row.stripeId === null) continue
			const { payments } = await gateway.readCustomer(row.stripeId)
			const paid = payments.filter(({ product, paidAt }) => {
				const age = now - paidAt.getTime()
				return (
					product !== null &&
					running.products.has(product) &&
					age >= newest &&
					age <= oldest
				)
			})
			if (paid.length === 0) continue
			const kept = await purchase.queries.findMany(
				{ where: { stripeId: { in: paid.map(({ id }) => id) } } },
				M,
			)
			const known = new Set(kept.map((one) => one.stripeId))
			for (const { id, customerId, paidAt } of paid) {
				if (known.has(id)) continue
				logger.error(
					{ payment: id, customer: customerId, paidAt: paidAt.toISOString() },
					'A paid payment has no purchase.',
				)
			}
		}
	}
}

/** Every day: the ledger's balances, then Stripe's payments (D-379). */
async function audit(logger: Logger): Promise<void> {
	const running = runningOf('stripe.audit')
	await auditLedger(running, logger)
	// Last, so that an unreachable Stripe leaves the ledger audited.
	const { stripe, purchase } = running
	if (stripe !== undefined && purchase !== undefined) {
		await auditPayments(stripe.gateway, purchase, running, logger)
	}
}

export const auditJob: RecurringJob<'stripe.audit'> = defineJob({
	name: 'stripe.audit',
	every: 24 * hour,
	run: ({ logger }) => audit(logger),
})
