// The plugin's jobs (D-371 point 5, D-375), named `stripe.*`: an event's
// sync, a customer's sync and close, a second subscription's refund, and the
// hourly reconciliation, which catches what a lost webhook or a failed job
// left behind.
import type { Job, RecurringJob } from '@ultimabase/jobs'
import { payersAmong } from '@ultimabase/credits/internal'
import { defineJob } from '@ultimabase/jobs'
import { transaction } from 'ultimabase'
import { auditJob } from './audit.ts'
import type { Customer } from './customer.ts'
import { locked } from './customer.ts'
import { strings } from './job-input.ts'
import type { RecoveryGateway } from './billing-gateway.ts'
import { duplicateJob } from './duplicates.ts'
import { M, StripeCustomer, StripeEvent, StripeScan } from './models.ts'
import { profileJob } from './profile.ts'
import { settleRisk } from './risk.ts'
import type { Running } from './running.ts'
import { payersOf, runningOf, stripeOf } from './running.ts'
import { syncCustomer } from './sync.ts'

const minute = 60 * 1000
const hour = 60 * minute
/**
 * How long a processed event stays: longer than Stripe retries a delivery
 * (3 days), so a late one is still stored once.
 */
const keepEvents = 90 * 24 * hour
/** The customers the reconciliation reads at once. */
const page = 500
/** The events a first scan reads back. */
const firstScan = 24 * hour
/** How far a scan reads again before the last one's end: Stripe lists late. */
const overlap = 10 * minute
/**
 * A sync that began this long after a customer's last event read it: the
 * margin covers the clocks' gap.
 */
const margin = minute

/** Syncs one customer: an event's, or one the reconciliation found stale. */
const syncJob = defineJob({
	name: 'stripe.sync',
	input: strings('customer'),
	key: ({ customer }) => customer,
	run: async ({ input }) => {
		await syncCustomer(input.customer)
	},
})

/**
 * Acts on a payment at risk (D-388), enqueues the sync of the customer a
 * stored event is about, then marks it processed. The sync's key merges the
 * events of one customer that arrive together into one waiting run, which
 * begins after them all (D-365).
 */
export const eventJob: Job<'stripe.event', { readonly event: string }> =
	defineJob({
		name: 'stripe.event',
		input: strings('event'),
		key: ({ event }) => event,
		run: async ({ input, logger }) => {
			const event = await StripeEvent.findUnique(
				{ where: { id: input.event } },
				M,
			)
			if (event === null || event.processedAt !== null) return
			const { gateway } = stripeOf('stripe.event')
			const customerId = await gateway.customerOf(
				event.objectType,
				event.objectId,
			)
			const where = { stripeId: customerId }
			const row =
				customerId === null
					? null
					: await StripeCustomer.findUnique({ where }, M)
			if (customerId !== null && row !== null) {
				await settleRisk(event, customerId, logger)
			}
			// A customer with no row yet is synced by the hourly scan.
			await transaction(async () => {
				if (row !== null) await syncJob.enqueue({ customer: row.id })
				const data = { processedAt: new Date() }
				await StripeEvent.update({ where: { id: event.id }, data }, M)
			})
		},
	})

/**
 * Closes the customer of a deleted payer: Stripe deletes it, which ends its
 * subscriptions, and its row goes. A payer still stored, even in the trash,
 * keeps it (D-503).
 */
export const closeJob: Job<
	'stripe.close',
	{ readonly model: string; readonly payer: string }
> = defineJob({
	name: 'stripe.close',
	input: strings('model', 'payer'),
	key: ({ model, payer }) => `${model}:${payer}`,
	run: async ({ input, logger }) => {
		const running = runningOf('stripe.close')
		const { gateway } = stripeOf('stripe.close')
		const queries = payersOf(running).get(input.model)
		if (queries === undefined) {
			logger.warn(input, 'No billing model names this payer model.')
			return
		}
		const model = { name: input.model, queries }
		const { gone } = await payersAmong(model, [input.payer])
		if (!gone.has(input.payer)) return
		const held = await StripeCustomer.findUnique({ where: input }, M)
		if (held === null) return
		await locked(held.id, async (row: Customer) => {
			if (row.stripeId !== null) await gateway.deleteCustomer(row.stripeId)
			await StripeCustomer.delete({ where: { id: row.id } }, M)
		})
	},
})

/** The customers among `rows` whose payer is gone, and those whose is hidden. */
async function goneOf(
	running: Running,
	rows: readonly Customer[],
): Promise<{
	readonly gone: ReadonlySet<string>
	readonly hidden: ReadonlySet<string>
}> {
	const payers = payersOf(running)
	const gone = new Set<string>()
	const hidden = new Set<string>()
	for (const [model, held] of Map.groupBy(rows, (row) => row.model)) {
		const queries = payers.get(model)
		if (queries === undefined) continue
		const ids = held.map(({ payer }) => payer)
		const read = await payersAmong({ name: model, queries }, ids)
		for (const row of held) {
			if (read.gone.has(row.payer)) gone.add(row.id)
			else if (!read.found.has(row.payer)) hidden.add(row.id)
		}
	}
	return { gone, hidden }
}

/** Whether the customer needs a sync: its period ended since the last one. */
const stale = (row: Customer, now: number): boolean =>
	row.stripeId !== null &&
	row.renewsAt !== null &&
	row.renewsAt.getTime() <= now

/**
 * Closes the customers of deleted payers, and syncs those whose period
 * ended: a renewal whose events were lost. Pages by id from a cursor; a
 * cursor row deleted meanwhile ends the scan, and the next hour reads on.
 */
async function scanCustomers(running: Running, now: number): Promise<void> {
	const gone: { readonly model: string; readonly payer: string }[] = []
	for (let cursor: string | undefined; ;) {
		const rows = await StripeCustomer.findMany(
			{
				orderBy: { id: 'asc' },
				take: page,
				...(cursor === undefined ? {} : { cursor: { id: cursor }, skip: 1 }),
			},
			M,
		)
		const payers = await goneOf(running, rows)
		for (const row of rows) {
			if (payers.gone.has(row.id)) gone.push(row)
			else if (!payers.hidden.has(row.id) && stale(row, now)) {
				await syncJob.enqueue({ customer: row.id })
			}
		}
		cursor = rows.at(-1)?.id
		if (rows.length < page) break
	}
	// Closed once the scan ends, so that no close deletes its cursor row.
	for (const { model, payer } of gone) await closeJob.enqueue({ model, payer })
}

/**
 * Syncs the customers Stripe's events changed since the last scan and that
 * no sync read since: what a lost webhook missed (D-375). Its cost follows
 * the account's activity, not its number of customers.
 */
async function scanEvents(
	gateway: RecoveryGateway,
	now: number,
): Promise<void> {
	const where = { name: 'events' }
	const last = await StripeScan.findUnique({ where }, M)
	const since = (last?.until.getTime() ?? now - firstScan) - overlap
	const changed = await gateway.changedSince(new Date(since))
	const ids = [...changed.keys()]
	for (let at = 0; at < ids.length; at += page) {
		const stripeId = { in: ids.slice(at, at + page) }
		const rows = await StripeCustomer.findMany({ where: { stripeId } }, M)
		for (const row of rows) {
			const event = changed.get(row.stripeId ?? '')?.getTime() ?? now
			if (row.syncedAt === null || row.syncedAt.getTime() < event + margin) {
				await syncJob.enqueue({ customer: row.id })
			}
		}
	}
	const until = new Date(now)
	await StripeScan.upsert(
		{ where, create: { ...where, until }, update: { until } },
		M,
	)
}

/**
 * Every hour: closes the customers of deleted payers, syncs those past a
 * renewal, enqueues the events still waiting, deletes the old processed
 * ones, then syncs the customers whose events were lost.
 */
async function reconcile(): Promise<void> {
	const running = runningOf('stripe.reconcile')
	if (running.stripe === undefined) return
	const now = Date.now()
	await scanCustomers(running, now)
	// A page at a time, so that a backlog never loads whole. No `skip`: a
	// cursor row processed meanwhile no longer matches, and would make it
	// skip a waiting one. The job, keyed by its event, runs the cursor row
	// once.
	for (let after: string | undefined; ;) {
		const waiting = await StripeEvent.findMany(
			{
				where: { processedAt: null },
				select: { id: true },
				orderBy: { id: 'asc' },
				take: page,
				...(after === undefined ? {} : { cursor: { id: after } }),
			},
			M,
		)
		for (const { id } of waiting) await eventJob.enqueue({ event: id })
		after = waiting.at(-1)?.id
		if (waiting.length < page) break
	}
	const old = new Date(now - keepEvents)
	await StripeEvent.deleteMany({ where: { processedAt: { lt: old } } }, M)
	// Last, so that an unreachable Stripe leaves the rest done.
	await scanEvents(running.stripe.gateway, now)
}

const reconcileJob: RecurringJob<'stripe.reconcile'> = defineJob({
	name: 'stripe.reconcile',
	every: hour,
	run: reconcile,
})

/** The jobs the plugin adds (D-369). */
export const stripeJobs: readonly (
	Job<string, never> | RecurringJob<string>
)[] = [
	eventJob,
	syncJob,
	closeJob,
	duplicateJob,
	profileJob,
	reconcileJob,
	auditJob,
]
