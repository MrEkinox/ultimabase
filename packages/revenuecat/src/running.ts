// The running plugin's state, which its server calls and jobs read: one
// application runs at a time in a realm.
import type { Logger, QueryOptions } from 'ultimabase'
import type { RevenueCatClient } from './client.ts'
import { unavailable } from './client.ts'
import type { Enums } from './kinds.ts'
import type { Placed, Product } from './product.ts'

/** A row as the plugin reads it, from a model it does not type. */
export type Row = { readonly id: string; readonly [field: string]: unknown }

/** The queries the plugin sends to the application's models. */
export interface Rows {
	findUnique(args: object, options: QueryOptions): Promise<Row | null>
	findMany(args: object, options: QueryOptions): Promise<readonly Row[]>
	create(args: object, options: QueryOptions): Promise<Row>
	update(args: object, options: QueryOptions): Promise<Row>
	upsert(args: object, options: QueryOptions): Promise<Row>
	updateManyAndReturn(
		args: object,
		options: QueryOptions,
	): Promise<readonly Row[]>
	groupBy(args: object, options: QueryOptions): Promise<readonly object[]>
}

const methods = [
	'findUnique',
	'findMany',
	'create',
	'update',
	'upsert',
	'updateManyAndReturn',
	'groupBy',
]

const isRows = (queries: object): queries is Rows =>
	methods.every((name) => typeof Reflect.get(queries, name) === 'function')

/** A model's queries, as the plugin sends them. */
export function rowsOf(queries: object): Rows {
	if (isRows(queries)) return queries
	throw new TypeError('A model’s queries were expected.')
}

/** A model the plugin writes, with its payer's. */
export interface Billing {
	readonly name: string
	readonly queries: Rows
	/** The payer's or owner's model: its name and queries. */
	readonly payer: { readonly name: string; readonly queries: Rows }
	/** Its `product`, `price` and `entitlements` enums, if typed. */
	readonly enums: Enums
}

/** What the plugin holds while the application runs. */
export interface Running {
	/** `undefined` without keys: every call throws `PAYMENT_UNAVAILABLE`. */
	readonly revenueCat:
		{ readonly client: RevenueCatClient; readonly webhook: string } | undefined
	readonly products: readonly Product[]
	/** Each store id of the catalog, with its product and price. */
	readonly placed: ReadonlyMap<string, Placed>
	readonly subscription: Billing | undefined
	readonly purchase: Billing | undefined
	readonly balance: Billing | undefined
	readonly history: Billing | undefined
	/** The one payer model of the billing models (D-465 point 3). */
	readonly payer: Billing['payer'] | undefined
	readonly logger: Logger
	/** Each record product id's store id, read from `/products` (D-465). */
	readonly storeIds: Map<string, string>
	/** Each entitlement's record id, by its identifier. */
	readonly entitlementIds: Map<string, string>
}

let running: Running | undefined

export const useRunning = (state: Running | undefined): void => {
	running = state
}

/** The running plugin; a call before the application starts is a bug. */
export function runningOf(entry: string): Running {
	if (running === undefined) {
		throw new Error(
			`${entry} runs while an application with revenueCatPlugin() runs.`,
		)
	}
	return running
}

/** The client, or `PAYMENT_UNAVAILABLE` without keys (D-457). */
export function clientOf(entry: string): RevenueCatClient {
	const { revenueCat } = runningOf(entry)
	if (revenueCat === undefined) throw unavailable()
	return revenueCat.client
}

/**
 * The store id of a record product id, read again from `/products` when
 * the process does not know it; `null` for an id RevenueCat lacks.
 */
export async function storeIdOf(
	state: Running,
	client: RevenueCatClient,
	record: string | null,
): Promise<string | null> {
	if (record === null) return null
	const known = state.storeIds.get(record)
	if (known !== undefined) return known
	for (const one of await client.products()) {
		state.storeIds.set(one.id, one.store_identifier)
	}
	return state.storeIds.get(record) ?? null
}

/** An entitlement's record id, by its identifier, or `null`. */
export async function entitlementIdOf(
	state: Running,
	client: RevenueCatClient,
	key: string,
): Promise<string | null> {
	const known = state.entitlementIds.get(key)
	if (known !== undefined) return known
	for (const one of await client.entitlements()) {
		state.entitlementIds.set(one.lookup_key, one.id)
	}
	return state.entitlementIds.get(key) ?? null
}
