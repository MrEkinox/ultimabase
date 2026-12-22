// What RevenueCat's API v2 answers, as the plugin reads it: each response is
// checked against these schemas (D-457 point 1), so that a field RevenueCat
// renames fails a sync with its name instead of writing a wrong row.
import { z } from 'zod'

/** Where a payment was made: RevenueCat's two environments. */
export type Environment = 'production' | 'sandbox'

export const environments: readonly Environment[] = ['production', 'sandbox']

/** RevenueCat's subscription statuses (D-459 point 1). */
export const statuses = [
	'trialing',
	'active',
	'in_grace_period',
	'in_billing_retry',
	'paused',
	'expired',
	'incomplete',
	'unknown',
] as const

export type Status = (typeof statuses)[number]

/** A subscription, as `/customers/{id}/subscriptions` lists it. */
export interface Subscription {
	readonly id: string
	readonly customer_id: string
	/** A record id, `prod…`, or null for a store product RevenueCat lacks. */
	readonly product_id: string | null
	readonly starts_at: number
	readonly current_period_ends_at: number | null
	readonly ends_at: number | null
	readonly gives_access: boolean
	readonly auto_renewal_status: string
	readonly status: Status
	readonly entitlements: readonly string[]
	readonly environment: Environment
	readonly store: string
	/** The store's id of its latest transaction (D-465 point 5). */
	readonly store_subscription_identifier: string
	/** The product it renews into, when it changes at the period's end. */
	readonly next_product_id: string | null
	/** Where the payer manages it in its store, when it has a page. */
	readonly management_url: string | null
}

/** A listed subscription; its embedded entitlements may hold a page only. */
export type Listed = Subscription & { readonly moreEntitlements: boolean }

/**
 * A subscription the payer pays for and that would bill again: not a grant,
 * not ended, and renewing, into another product, after a pause or a retry
 * included (D-465 point 10).
 */
export const isRenewing = (one: Subscription): boolean =>
	one.store !== 'promotional' &&
	one.status !== 'expired' &&
	one.auto_renewal_status !== 'will_not_renew'

/** The stores whose portal link RevenueCat signs for the payer (D-461). */
export const signedPortal: ReadonlySet<string> = new Set([
	'rc_billing',
	'paddle',
])

/** The stores whose subscriptions RevenueCat cancels by API (D-461 point 2). */
export const cancelable: ReadonlySet<string> = new Set([
	'rc_billing',
	'play_store',
])

/** A purchase paid once, as `/customers/{id}/purchases` lists it. */
export interface Purchase {
	readonly id: string
	readonly customer_id: string
	readonly product_id: string | null
	readonly purchased_at: number
	readonly quantity: number
	/** `unknown` for a status RevenueCat adds later. */
	readonly status: 'owned' | 'refunded' | 'unknown'
	readonly environment: Environment
	readonly store: string
	/** The store's transaction id, which its event names. */
	readonly store_purchase_identifier: string
}

/** A customer's event, as `/customers/{id}/events` lists it. */
export interface CustomerEvent {
	readonly id: string
	/** As the webhook names it: `RENEWAL`, without `PURCHASES_`. */
	readonly type: string
	readonly body: EventBody
}

/** What the plugin reads of an event's body, webhook's or list's. */
export interface EventBody {
	readonly app_user_id?: string | null | undefined
	readonly original_app_user_id?: string | null | undefined
	readonly aliases?: readonly string[] | null | undefined
	readonly transferred_from?: readonly string[] | null | undefined
	readonly transferred_to?: readonly string[] | null | undefined
	readonly environment?: string | null | undefined
	readonly store?: string | null | undefined
	readonly product_id?: string | null | undefined
	readonly transaction_id?: string | null | undefined
	readonly period_type?: string | null | undefined
	readonly price?: number | null | undefined
	readonly price_in_purchased_currency?: number | null | undefined
	readonly currency?: string | null | undefined
	readonly purchased_at_ms?: number | null | undefined
	readonly cancel_reason?: string | null | undefined
}

/** A product of the project, as `/products` lists it. */
export interface StoreProduct {
	readonly id: string
	readonly store_identifier: string
	readonly type: string
	readonly state: string
}

/** An entitlement of the project, as `/entitlements` lists it. */
export interface Entitlement {
	readonly id: string
	readonly lookup_key: string
}

/** A list's page. */
export interface Page<T> {
	readonly items: readonly T[]
	readonly next_page: string | null
}

const id = z.string().min(1)
const optional = <T extends z.ZodType>(schema: T) => schema.nullish()
const entitlementList = z.object({
	items: z.array(z.object({ lookup_key: z.string() })),
	next_page: z.string().nullish(),
})
const environment = z.enum(environments)

const subscription = z
	.object({
		id,
		customer_id: id,
		product_id: id.nullable(),
		starts_at: z.number(),
		current_period_ends_at: z.number().nullable(),
		ends_at: z.number().nullable(),
		gives_access: z.boolean(),
		auto_renewal_status: z.string(),
		// A status RevenueCat adds later is read as unknown.
		status: z.enum(statuses).catch('unknown'),
		entitlements: entitlementList,
		environment,
		store: z.string(),
		store_subscription_identifier: id,
		management_url: z.string().nullable(),
		pending_changes: optional(
			z.object({ product: optional(z.object({ id })) }),
		),
	})
	.transform(({ entitlements, pending_changes, ...rest }): Listed => ({
		...rest,
		entitlements: entitlements.items.map((item) => item.lookup_key),
		next_product_id: pending_changes?.product?.id ?? null,
		moreEntitlements: (entitlements.next_page ?? null) !== null,
	}))

const purchase: z.ZodType<Purchase> = z.object({
	id,
	customer_id: id,
	product_id: id.nullable(),
	purchased_at: z.number(),
	quantity: z.number().int().positive(),
	// A status RevenueCat adds later is read as unknown.
	status: z.enum(['owned', 'refunded', 'unknown']).catch('unknown'),
	environment,
	store: z.string(),
	store_purchase_identifier: id,
})

const strings = optional(z.array(z.string()))
const text = optional(z.string())
const amount = optional(z.number())

/** An event's body: each field the plugin reads, each optional. */
export const eventBody: z.ZodType<EventBody> = z.object({
	app_user_id: text,
	original_app_user_id: text,
	aliases: strings,
	transferred_from: strings,
	transferred_to: strings,
	environment: text,
	store: text,
	product_id: text,
	transaction_id: text,
	period_type: text,
	price: amount,
	price_in_purchased_currency: amount,
	currency: text,
	purchased_at_ms: amount,
	cancel_reason: text,
})

const event: z.ZodType<CustomerEvent> = z
	.object({ id, type: z.string(), body: eventBody })
	.transform((read) => ({
		...read,
		type: read.type.replace(/^PURCHASES_/u, ''),
	}))

const product: z.ZodType<StoreProduct> = z.object({
	id,
	store_identifier: z.string(),
	type: z.string(),
	state: z.string(),
})

const entitlement: z.ZodType<Entitlement> = z.object({
	id,
	lookup_key: z.string(),
})

const page = <T>(item: z.ZodType<T>): z.ZodType<Page<T>> =>
	z.object({
		object: z.literal('list'),
		items: z.array(item),
		next_page: z
			.string()
			.nullish()
			.transform((next) => next ?? null),
	})

/** Each list the plugin reads, by its item. */
export const pages: {
	readonly subscriptions: z.ZodType<Page<Listed>>
	readonly purchases: z.ZodType<Page<Purchase>>
	readonly events: z.ZodType<Page<CustomerEvent>>
	readonly products: z.ZodType<Page<StoreProduct>>
	readonly entitlements: z.ZodType<Page<Entitlement>>
} = {
	subscriptions: page(subscription),
	purchases: page(purchase),
	events: page(event),
	products: page(product),
	entitlements: page(entitlement),
}

/** A management link, as `/authenticated_management_url` answers. */
export const managementUrl: z.ZodType<{ readonly management_url: string }> =
	z.object({ management_url: z.string() })

/** RevenueCat's error body. */
export const failure: z.ZodType<{
	readonly type: string
	readonly message: string
	readonly retryable?: boolean | null | undefined
	readonly backoff_ms?: number | null | undefined
}> = z.object({
	type: z.string(),
	message: z.string(),
	retryable: z.boolean().nullish(),
	backoff_ms: z.number().nullish(),
})
