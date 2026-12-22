// The plugin's jobs (D-457 point 5, D-460), named `revenuecat.*`: an event's
// syncs, a payer's sync and close, the hourly catch-up, and the daily audit.
import type { Job, RecurringJob } from '@ultimabase/jobs'
import { defineJob } from '@ultimabase/jobs'
import { transaction } from 'ultimabase'
import { cancelable, isRenewing } from './api.ts'
import { dailyJob } from './audit.ts'
import type { Customer } from './customer.ts'
import { strings } from './job-input.ts'
import { M, RevenueCatCustomer, RevenueCatEvent } from './models.ts'
import type { Running } from './running.ts'
import { clientOf, runningOf } from './running.ts'
import { syncPayer } from './sync.ts'

const minute = 60 * 1000
const hour = 60 * minute
/**
 * How long a processed event stays: longer than RevenueCat retries a
 * delivery (80 minutes), so a late one is still stored once.
 */
const keepEvents = 7 * 24 * hour
/** The customers the hourly job reads at once. */
const page = 500

/**
 * Syncs one payer: an event's, a call's, or one past its period's end.
 * RevenueCat sends the event of a period's end before its API says so: a
 * period that ends within the hour is read again just after (D-470).
 */
export const syncJob: Job<'revenuecat.sync', { readonly payer: string }> =
	defineJob({
		name: 'revenuecat.sync',
		input: strings('payer'),
		key: ({ payer }) => payer,
		run: async ({ input }) => {
			const next = await syncPayer(input.payer)
			const left = (next?.getTime() ?? Infinity) - Date.now()
			if (left < hour) await syncJob.enqueue(input, { after: left + minute })
		},
	})

const isStrings = (value: unknown): value is readonly string[] =>
	Array.isArray(value) && value.every((one) => typeof one === 'string')

/** The ids among `ids` that are payers of the application. */
async function payersAmong(
	running: Running,
	ids: readonly string[],
): Promise<readonly string[]> {
	const { payer } = running
	if (payer === undefined || ids.length === 0) return []
	const args = { where: { id: { in: ids } }, select: { id: true } }
	return (await payer.queries.findMany(args, M)).map(({ id }) => id)
}

/**
 * Enqueues the sync of each payer a stored event names, then marks it
 * processed (D-465 point 7). The sync's key merges the events of one payer
 * that arrive together into one waiting run (D-365).
 */
export const eventJob: Job<'revenuecat.event', { readonly event: string }> =
	defineJob({
		name: 'revenuecat.event',
		input: strings('event'),
		key: ({ event }) => event,
		run: async ({ input }) => {
			const where = { id: input.event }
			const event = await RevenueCatEvent.findUnique({ where }, M)
			if (event === null || event.processedAt !== null) return
			const named: unknown = JSON.parse(event.customers)
			const ids = isStrings(named) ? named : []
			const payers = await payersAmong(runningOf('revenuecat.event'), ids)
			await transaction(async () => {
				for (const payer of payers) await syncJob.enqueue({ payer })
				const data = { processedAt: new Date() }
				await RevenueCatEvent.update({ where, data }, M)
			})
		},
	})

/**
 * Closes the customer of a deleted payer (D-461 point 7): cancels what
 * RevenueCat can cancel, warns about what only the payer can, deletes the
 * customer, then its row. A payer still there keeps it.
 */
export const closeJob: Job<'revenuecat.close', { readonly payer: string }> =
	defineJob({
		name: 'revenuecat.close',
		input: strings('payer'),
		key: ({ payer }) => payer,
		run: async ({ input, logger }) => {
			const running = runningOf('revenuecat.close')
			if (running.payer === undefined) {
				logger.warn(input, 'No billing model names this payer model.')
				return
			}
			if ((await payersAmong(running, [input.payer])).length > 0) return
			const client = clientOf('revenuecat.close')
			for (const one of await client.subscriptions(input.payer)) {
				if (!isRenewing(one)) continue
				if (cancelable.has(one.store)) {
					await client.cancel(one.id)
					continue
				}
				logger.warn(
					{ subscription: one.id, store: one.store },
					'A deleted payer keeps a subscription its store bills: only the payer can cancel it.',
				)
			}
			await client.deleteCustomer(input.payer)
			await RevenueCatCustomer.deleteMany({ where: { payer: input.payer } }, M)
		},
	})

/**
 * Whether the customer needs a sync: its period ended more than an hour ago,
 * and its renewal's or expiration's event was lost (D-460 point 6); or its
 * last sync begun wrote nothing, RevenueCat being down through its attempts.
 */
const stale = (row: Customer, now: number): boolean =>
	row.syncsBegun > row.syncWritten ||
	(row.renewsAt !== null && row.renewsAt.getTime() <= now - hour)

/**
 * Closes the customers of deleted payers, and syncs the stale ones. Pages by
 * id from a cursor. Without a billing model no payer can be read: every
 * customer would pass for a deleted payer's.
 */
async function scanCustomers(running: Running, now: number): Promise<void> {
	if (running.payer === undefined) return
	const gone: string[] = []
	for (let cursor: string | undefined; ;) {
		const rows = await RevenueCatCustomer.findMany(
			{
				orderBy: { id: 'asc' },
				take: page,
				...(cursor === undefined ? {} : { cursor: { id: cursor }, skip: 1 }),
			},
			M,
		)
		const kept = new Set(
			await payersAmong(
				running,
				rows.map(({ payer }) => payer),
			),
		)
		for (const row of rows) {
			if (!kept.has(row.payer)) gone.push(row.payer)
			else if (stale(row, now)) await syncJob.enqueue({ payer: row.payer })
		}
		cursor = rows.at(-1)?.id
		if (rows.length < page) break
	}
	// Closed once the scan ends, so that no close deletes its cursor row.
	for (const payer of gone) await closeJob.enqueue({ payer })
}

/**
 * Every hour: closes and syncs customers, enqueues the events still
 * waiting, and deletes the old processed ones.
 */
async function hourly(): Promise<void> {
	const running = runningOf('revenuecat.hourly')
	if (running.revenueCat === undefined) return
	const now = Date.now()
	await scanCustomers(running, now)
	// A page at a time, so that a backlog never loads whole. No `skip`: a
	// cursor row processed meanwhile no longer matches, and would make it
	// skip a waiting one. The job, keyed by its event, runs the cursor row
	// once.
	for (let after: string | undefined; ;) {
		const waiting = await RevenueCatEvent.findMany(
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
	await RevenueCatEvent.deleteMany({ where: { processedAt: { lt: old } } }, M)
}

const hourlyJob: RecurringJob<'revenuecat.hourly'> = defineJob({
	name: 'revenuecat.hourly',
	every: hour,
	run: hourly,
})

/** The jobs the plugin adds (D-369). */
export const revenueCatJobs: readonly (
	Job<string, never> | RecurringJob<string>
)[] = [eventJob, syncJob, closeJob, hourlyJob, dailyJob]
