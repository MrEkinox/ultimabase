// @ultimabase/revenuecat/testing (D-463): a RevenueCat project in memory.
// Its secret key reaches it wherever a real key reaches RevenueCat, so a
// test runs the application's own calls, and no test reaches RevenueCat.
import { createHmac } from 'node:crypto'
import type {
	CustomerEvent,
	Entitlement,
	Purchase,
	StoreProduct,
	Subscription,
} from './api.ts'
import type { Answer, Call } from './client.ts'
import { addFake } from './client.ts'

export type {
	CustomerEvent,
	Entitlement,
	EventBody,
	Purchase,
	StoreProduct,
	Subscription,
} from './api.ts'
export type { Answer, Call } from './client.ts'

/** A customer of the fake project; a test writes its records itself. */
export interface FakeCustomer {
	readonly subscriptions: Subscription[]
	readonly purchases: Purchase[]
	/** Its events, oldest first; the API lists them newest first. */
	readonly events: CustomerEvent[]
}

/** A RevenueCat project in memory. */
export interface FakeRevenueCat {
	readonly projectId: string
	/** Its secret key: hand it to `revenueCatPlugin`'s keys. */
	readonly secret: string
	readonly webhookSecret: string
	readonly products: StoreProduct[]
	readonly entitlements: Entitlement[]
	readonly customers: Map<string, FakeCustomer>
	/** Each call the plugin made, in order. */
	readonly calls: Call[]
	/** Answers the next calls get before the project answers them. */
	readonly failures: Answer[]
	/** The customer `id`, created when the project lacks it. */
	customer(id: string): FakeCustomer
	/** Stops its secret from reaching it. */
	close(): void
}

const list = (items: readonly unknown[], next: string | null = null) => ({
	object: 'list',
	items,
	next_page: next,
})
const ok = (body: unknown): Answer => ({ status: 200, body })
const missing: Answer = {
	status: 404,
	body: { type: 'resource_missing', message: 'Not found.' },
}

/** One page of `items` after the `starting_after` item, `limit` long. */
function paged<T extends { readonly id: string }>(
	items: readonly T[],
	query: Readonly<Record<string, string>> = {},
	shape: (item: T) => unknown = (item) => item,
): Answer {
	const after = query['starting_after']
	const start =
		after === undefined ? 0 : items.findIndex(({ id }) => id === after) + 1
	const limit = Number(query['limit'] ?? '20')
	const page = items.slice(start, start + limit)
	const more = start + limit < items.length
	return ok(list(page.map(shape), more ? 'next' : null))
}

/** A subscription as the API writes it. */
const written = ({ entitlements, next_product_id, ...rest }: Subscription) => ({
	...rest,
	object: 'subscription',
	entitlements: list(entitlements.map((lookup_key) => ({ lookup_key }))),
	pending_changes:
		next_product_id === null ? null : { product: { id: next_product_id } },
})

let projects = 0

/** A new RevenueCat project in memory; `secret` reaches it. */
export function fakeRevenueCat(): FakeRevenueCat {
	projects += 1
	const suffix = `${String(projects)}${String(Date.now())}`
	const secret = `sk_fake_${suffix}`
	const customers = new Map<string, FakeCustomer>()
	const calls: Call[] = []
	const failures: Answer[] = []
	const products: StoreProduct[] = []
	const entitlements: Entitlement[] = []
	let grants = 0
	const customer = (id: string): FakeCustomer => {
		const known = customers.get(id)
		if (known !== undefined) return known
		const created = { subscriptions: [], purchases: [], events: [] }
		customers.set(id, created)
		return created
	}
	const subscription = (id: string) =>
		[...customers.values()]
			.flatMap(({ subscriptions }) => subscriptions)
			.findIndex((one) => one.id === id)
	const update = (id: string, change: Partial<Subscription>) => {
		for (const one of customers.values()) {
			const at = one.subscriptions.findIndex((sub) => sub.id === id)
			const held = one.subscriptions[at]
			if (held !== undefined) one.subscriptions[at] = { ...held, ...change }
		}
	}
	const keyOf = (id: unknown) =>
		entitlements.find((one) => one.id === id)?.lookup_key
	const grant = (id: string, body: Readonly<Record<string, unknown>>) => {
		const held = customers.get(id)
		const key = keyOf(body['entitlement_id'])
		const until = body['expires_at']
		if (held === undefined || key === undefined) return missing
		if (typeof until !== 'number') return { status: 400, body: {} }
		// RevenueCat's sandbox ignores, as answered, a grant ending within
		// two hours of a grant's end of the same entitlement (D-468 point 4).
		const ignored = held.subscriptions.some(
			(one) =>
				one.store === 'promotional' &&
				one.entitlements.includes(key) &&
				until < (one.ends_at ?? 0) + 2 * 3_600_000,
		)
		if (ignored) return ok({ object: 'customer', id })
		grants += 1
		const now = Date.now()
		held.subscriptions.push({
			id: `subPrm${String(grants)}`,
			customer_id: id,
			product_id: null,
			starts_at: now,
			current_period_ends_at: until,
			ends_at: until,
			gives_access: true,
			auto_renewal_status: 'will_not_renew',
			status: 'active',
			entitlements: [key],
			environment: 'production',
			store: 'promotional',
			store_subscription_identifier: `promo${String(grants)}`,
			next_product_id: null,
			management_url: null,
		})
		return ok({ object: 'customer', id })
	}
	const revoke = (id: string, body: Readonly<Record<string, unknown>>) => {
		const held = customers.get(id)
		const key = keyOf(body['entitlement_id'])
		if (held === undefined || key === undefined) return missing
		for (const one of held.subscriptions) {
			if (one.store !== 'promotional' || !one.entitlements.includes(key)) {
				continue
			}
			update(one.id, {
				status: 'expired',
				gives_access: false,
				ends_at: Date.now(),
			})
		}
		return ok({ object: 'customer', id })
	}
	const answer = ({ method, path, query = {}, body = {} }: Call): Answer => {
		const parts = path.split('/').slice(1).map(decodeURIComponent)
		const [root, id = '', what, action] = parts
		const record: Readonly<Record<string, unknown>> = { ...body }
		if (root === 'products') return paged(products, query)
		if (root === 'entitlements') return paged(entitlements, query)
		if (root === 'subscriptions') {
			if (subscription(id) === -1) return missing
			const one = [...customers.values()]
				.flatMap(({ subscriptions }) => subscriptions)
				.find((sub) => sub.id === id)
			if (what === 'authenticated_management_url') {
				if (one?.store !== 'rc_billing' && one?.store !== 'paddle') {
					return missing
				}
				return ok({ management_url: `https://pay.rev.cat/manage/${id}` })
			}
			update(id, {
				auto_renewal_status: 'will_not_renew',
				ends_at: one?.current_period_ends_at ?? null,
			})
			return ok(one)
		}
		if (method === 'POST' && what === undefined) {
			const created = String(record['id'])
			if (customers.has(created)) return { status: 409, body: {} }
			customer(created)
			return { status: 201, body: { id: created } }
		}
		const held = customers.get(id)
		if (method === 'DELETE') {
			if (held === undefined) return missing
			customers.delete(id)
			return ok({ deleted: true })
		}
		if (action === 'grant_entitlement') return grant(id, record)
		if (action === 'revoke_granted_entitlement') return revoke(id, record)
		if (held === undefined) return missing
		if (what === 'subscriptions') {
			return paged(held.subscriptions, query, written)
		}
		if (what === 'purchases') return paged(held.purchases, query)
		const environment = (query['environment'] ?? 'production').toUpperCase()
		const events = held.events
			.filter((one) => one.body.environment?.toUpperCase() === environment)
			.toReversed()
		return paged(events, query)
	}
	const close = addFake(secret, async (call) => {
		calls.push(call)
		return failures.shift() ?? answer(call)
	})
	return {
		projectId: `proj${suffix}`,
		secret,
		webhookSecret: `whsec_fake_${suffix}`,
		products,
		entitlements,
		customers,
		calls,
		failures,
		customer,
		close,
	}
}

/** The signature header RevenueCat sends with `payload` (D-457 point 4). */
export function signature(
	payload: string,
	secret: string,
	at: number = Date.now(),
): string {
	const t = String(Math.floor(at / 1000))
	const v1 = createHmac('sha256', secret)
		.update(`${t}.${payload}`)
		.digest('hex')
	return `t=${t},v1=${v1}`
}

/** Posts `payload` to the plugin's webhook at `url`, signed. */
export const postEvent = async (
	url: string,
	payload: string,
	options: { readonly secret: string; readonly path?: string | undefined },
): Promise<Response> =>
	fetch(`${url}${options.path ?? '/webhooks/revenuecat'}`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-revenuecat-webhook-signature': signature(payload, options.secret),
		},
		body: payload,
	})
