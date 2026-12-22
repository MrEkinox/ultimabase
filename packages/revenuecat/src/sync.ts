// A payer's sync (D-460, D-465): what RevenueCat holds now is written to the
// application's subscription and purchase rows, and its payments' events
// give their credits once. RevenueCat is read outside any transaction; the
// write takes the customer's row, so no sync begun before overwrites a
// newer one (D-375).
import { transaction } from 'ultimabase'
import type { CreditAmount } from '@ultimabase/credits'
import { settleCredits, totals } from '@ultimabase/credits/internal'
import type { Purchase, Subscription } from './api.ts'
import { environments } from './api.ts'
import type { Paid, Read } from './amounts.ts'
import {
	byTransaction,
	isPayment,
	isRefund,
	isReversal,
	newestOf,
} from './amounts.ts'
import type { RevenueCatClient } from './client.ts'
import type { Customer } from './customer.ts'
import { customerRow } from './customer.ts'
import { M, RevenueCatCustomer } from './models.ts'
import type { Billing, Row, Running } from './running.ts'
import { clientOf, runningOf, storeIdOf } from './running.ts'

const hour = 60 * 60 * 1000
const day = 24 * hour
/** RevenueCat's renewal statuses after which a subscription renews. */
const renewing = new Set([
	'will_renew',
	'will_change_product',
	'has_already_renewed',
])

/** A subscription or purchase, with its store ids. */
type Resolved<T> = T & {
	readonly storeProduct: string | null
	readonly nextProduct: string | null
}

/** What a sync read of the customer. */
interface State {
	readonly subscriptions: readonly Resolved<Subscription>[]
	readonly purchases: readonly Resolved<Purchase>[]
	readonly read: readonly Read[]
	readonly paid: ReadonlyMap<string, Paid>
}

const connect = (id: string) => ({ connect: { id } })

const same = (value: unknown, held: unknown): boolean => {
	if (value instanceof Date && held instanceof Date) {
		return value.getTime() === held.getTime()
	}
	if (Array.isArray(value) && Array.isArray(held)) {
		return (
			value.length === held.length && value.every((one, at) => one === held[at])
		)
	}
	return value === held
}

const payerIdOf = (row: Row): unknown => Reflect.get(Object(row['payer']), 'id')

/**
 * Creates the row of `revenueCatId`, or updates it when a value changed or
 * it moved to another payer: a sync that finds it unchanged writes nothing,
 * so the model's hooks run on a change only.
 */
async function save(
	model: Billing,
	revenueCatId: string,
	payer: string,
	values: (row: Row | null) => Readonly<Record<string, unknown>>,
): Promise<void> {
	const where = { revenueCatId }
	// The payer's id, to tell a transfer.
	const include = { payer: { select: { id: true } } }
	const row = await model.queries.findUnique({ where, include }, M)
	const data = values(row)
	if (row === null) {
		const create = { ...data, revenueCatId, payer: connect(payer) }
		await model.queries.create({ data: create }, M)
		return
	}
	const moved = payerIdOf(row) !== payer
	const changed = Object.entries(data).some(([k, v]) => !same(v, row[k]))
	if (!moved && !changed) return
	const update = moved ? { ...data, payer: connect(payer) } : data
	await model.queries.update({ where: { id: row.id }, data: update }, M)
}

/** The catalog's place of a store id, or null, logged once per sync. */
function placeOf(running: Running, storeProduct: string, payer: string) {
	const placed = running.placed.get(storeProduct)
	if (placed === undefined) {
		running.logger.error(
			{ product: storeProduct, payer },
			'A RevenueCat product is not in the catalog.',
		)
	}
	return placed
}

/** The entitlements the model's enum takes; the others are logged. */
function entitlementsOf(
	running: Running,
	model: Billing,
	one: Subscription,
): readonly string[] {
	const values = model.enums.entitlement?.values
	if (values === undefined) return one.entitlements
	const kept = one.entitlements.filter((key) => values.includes(key))
	const missed = one.entitlements.filter((key) => !values.includes(key))
	if (missed.length > 0) {
		running.logger.error(
			{ subscription: one.id, entitlements: missed },
			`A RevenueCat subscription gives entitlements ${model.name}'s enum misses.`,
		)
	}
	return kept
}

async function writeSubscriptions(
	running: Running,
	model: Billing,
	payer: string,
	state: State,
): Promise<void> {
	for (const one of state.subscriptions) {
		// A granted entitlement has no store product (D-465 point 9).
		const store = one.storeProduct
		const placed = store === null ? undefined : placeOf(running, store, payer)
		const next =
			one.nextProduct === null ? undefined : running.placed.get(one.nextProduct)
		const willRenew = renewing.has(one.auto_renewal_status)
		const paid =
			state.paid.get(one.store_subscription_identifier) ??
			(store === null
				? null
				: newestOf(state.read, one.environment, one.store, store, one.ends_at))
		const values = {
			product: placed?.product.key ?? null,
			price: placed?.price ?? null,
			storeProduct: store,
			store: one.store,
			environment: one.environment,
			status: one.status,
			givesAccess: one.gives_access,
			entitlements: entitlementsOf(running, model, one),
			willRenew,
			startedAt: new Date(one.starts_at),
			currentPeriodEnd:
				one.current_period_ends_at === null
					? null
					: new Date(one.current_period_ends_at),
			cancelAt:
				willRenew || one.ends_at === null ? null : new Date(one.ends_at),
			scheduledProduct: next?.product.key ?? null,
			scheduledPrice: next?.price ?? null,
			// A row keeps its amount when no newer payment is read (D-465).
			...(paid === null ? {} : paid),
		}
		await save(model, one.id, payer, () => values)
	}
	// A subscription RevenueCat no longer lists for the payer has ended.
	const listed = state.subscriptions.map(({ id }) => id)
	await model.queries.updateManyAndReturn(
		{
			where: {
				payer: { is: { id: payer } },
				revenueCatId: { notIn: listed },
				OR: [{ givesAccess: true }, { status: { not: 'expired' } }],
			},
			data: { givesAccess: false, status: 'expired' },
		},
		M,
	)
}

async function writePurchases(
	running: Running,
	model: Billing | undefined,
	payer: string,
	state: State,
): Promise<void> {
	for (const one of state.purchases) {
		const store = one.storeProduct
		if (store === null) continue
		if (one.status === 'unknown') {
			// Neither paid nor refunded for sure: it gives and takes nothing.
			running.logger.warn(
				{ purchase: one.id },
				'A RevenueCat purchase has a status the plugin does not know: it is left as it was.',
			)
			continue
		}
		const placed = placeOf(running, store, payer)
		const transactionId = one.store_purchase_identifier
		const refunded = one.status === 'refunded'
		if (placed !== undefined && placed.price === null) {
			const sums = totals(placed.gives, one.quantity)
			// Owned again after refunded: the store reversed it (D-466).
			const settled = { id: transactionId, lost: refunded, restores: true }
			await settleCredits(running.logger, payer, settled, sums, 'purchase')
		}
		if (model === undefined) continue
		const paid = state.paid.get(transactionId) ?? null
		await save(model, one.id, payer, (row) => {
			const amount = paid?.amount ?? row?.['amount'] ?? null
			return {
				product: placed?.price === null ? placed.product.key : null,
				storeProduct: store,
				store: one.store,
				environment: one.environment,
				quantity: one.quantity,
				...(paid === null ? {} : paid),
				refunded: amount === null ? null : refunded ? amount : 0,
				status: refunded ? 'refunded' : 'paid',
				paidAt: new Date(one.purchased_at),
			}
		})
	}
}

/** Gives what each new payment of a subscription gives, once (D-465). */
async function writeCredits(
	running: Running,
	payer: string,
	state: State,
): Promise<void> {
	for (const { events } of state.read) {
		for (const event of events) {
			const { transaction_id: id, product_id: product } = event.body
			if (typeof id !== 'string') continue
			if (isRefund(event) || isReversal(event)) {
				const settled = { id, lost: isRefund(event), restores: true }
				await settleCredits(
					running.logger,
					payer,
					settled,
					new Map(),
					'subscription',
				)
				continue
			}
			if (!isPayment(event) || typeof product !== 'string') continue
			const placed = running.placed.get(product)
			if (placed === undefined || placed.price === null) continue
			const gives: readonly CreditAmount[] = placed.gives
			if (gives.length === 0) continue
			const settled = { id, lost: false }
			await settleCredits(
				running.logger,
				payer,
				settled,
				totals(gives),
				'subscription',
			)
		}
	}
}

/**
 * When the hourly job reads the customer again: the next end of a live
 * period; a period already ended, which RevenueCat has not renewed yet,
 * is read again the next day.
 */
function renewsAtOf(state: State, readAt: number): Date | null {
	const times = state.subscriptions
		.filter((one) => one.gives_access)
		.flatMap((one) => [one.current_period_ends_at, one.ends_at])
		.filter((time) => time !== null)
		.map((time) => (time > readAt ? time : readAt + day))
	return times.length === 0 ? null : new Date(Math.min(...times))
}

/** Reads the customer: its rows whole, its events since the last read. */
async function readCustomer(
	running: Running,
	client: RevenueCatClient,
	row: Customer,
): Promise<State & { readonly newest: Readonly<Record<string, string>> }> {
	const after = { production: row.productionEvent, sandbox: row.sandboxEvent }
	const [subscriptions, purchases, ...lists] = await Promise.all([
		client.subscriptions(row.payer),
		client.purchases(row.payer),
		...environments.map((one) => client.events(row.payer, one, after[one])),
	])
	const newest: Record<string, string> = {}
	const read = environments.map((environment, at) => {
		const events = lists[at] ?? []
		const first = events[0]
		if (first !== undefined) newest[`${environment}Event`] = first.id
		return { environment, events: events.toReversed() }
	})
	const store = (id: string | null) => storeIdOf(running, client, id)
	return {
		subscriptions: await Promise.all(
			subscriptions.map(async (one) => ({
				...one,
				storeProduct: await store(one.product_id),
				nextProduct: await store(one.next_product_id),
			})),
		),
		purchases: await Promise.all(
			purchases.map(async (one) => ({
				...one,
				storeProduct: await store(one.product_id),
				nextProduct: null,
			})),
		),
		read,
		paid: byTransaction(read),
		newest,
	}
}

/**
 * Writes what RevenueCat holds of the payer. The sync takes the next number
 * of the customer's syncs, reads RevenueCat, then writes only when no sync
 * begun after it wrote first. Returns when the payer is to be read again.
 */
export async function syncPayer(payer: string): Promise<Date | null> {
	const running = runningOf('revenuecat.sync')
	const client = clientOf('revenuecat.sync')
	const held = await customerRow(payer)
	const [begun] = await RevenueCatCustomer.updateManyAndReturn(
		{ where: { id: held.id }, data: { syncsBegun: { increment: 1 } } },
		M,
	)
	if (begun === undefined) return null
	const readAt = Date.now()
	const state = await readCustomer(running, client, begun)
	const renewsAt = renewsAtOf(state, readAt)
	await transaction(async () => {
		const number = begun.syncsBegun
		const data = {
			syncWritten: number,
			syncedAt: new Date(readAt),
			renewsAt,
			...state.newest,
		}
		// The customer's lock, taken by the write.
		const [row] = await RevenueCatCustomer.updateManyAndReturn(
			{ where: { id: begun.id, syncWritten: { lt: number } }, data },
			M,
		)
		if (row === undefined) return
		const { subscription, purchase } = running
		if (subscription !== undefined) {
			await writeSubscriptions(running, subscription, payer, state)
		}
		await writePurchases(running, purchase, payer, state)
		await writeCredits(running, payer, state)
	})
	return renewsAt
}
