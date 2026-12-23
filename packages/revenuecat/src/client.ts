// RevenueCat's API v2, called with `fetch` (D-457 point 1): each answer is
// checked by its schema, an answer to retry waits for `Retry-After` (D-460
// point 4, D-465 point 12), and a customer RevenueCat does not know has
// nothing (D-465 point 8). A test reaches a fake registered under its
// secret key instead.
import { PublicError } from 'ultimabase'
import type { z } from 'zod'
import type {
	CustomerEvent,
	Entitlement,
	Environment,
	Purchase,
	Listed,
	StoreProduct,
	Subscription,
} from './api.ts'
import { failure, managementUrl, pages } from './api.ts'

/** A call to RevenueCat, its path under the project's. */
export interface Call {
	readonly method: 'GET' | 'POST' | 'DELETE'
	readonly path: string
	readonly query?: Readonly<Record<string, string>>
	readonly body?: object
}

/** RevenueCat's answer: its status, its JSON, and how long a 429 waits. */
export interface Answer {
	readonly status: number
	readonly body: unknown
	/** In seconds. */
	readonly retryAfter?: number
}

/** How the plugin reaches RevenueCat, or a fake. */
export type Transport = (call: Call) => Promise<Answer>

const fakes = new Map<string, Transport>()

/** Sends the calls made with `secret` to `transport`; returns its removal. */
export function addFake(secret: string, transport: Transport): () => void {
	fakes.set(secret, transport)
	return () => {
		if (fakes.get(secret) === transport) fakes.delete(secret)
	}
}

/** `PAYMENT_UNAVAILABLE`: no keys, or RevenueCat does not answer (D-457). */
export const unavailable = (cause?: unknown): Error =>
	new PublicError('PAYMENT_UNAVAILABLE', 'Payments are unavailable.', {
		cause,
	})

const base = 'https://api.revenuecat.com/v2/projects/'

/** RevenueCat itself, reached with `fetch`. */
function remote(projectId: string, secret: string): Transport {
	const root = `${base}${encodeURIComponent(projectId)}`
	return async ({ method, path, query, body }) => {
		const search = new URLSearchParams(query).toString()
		const url = `${root}${path}${search === '' ? '' : `?${search}`}`
		const response = await fetch(url, {
			method,
			headers: {
				authorization: `Bearer ${secret}`,
				...(body === undefined ? {} : { 'content-type': 'application/json' }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
			signal: AbortSignal.timeout(30_000),
		})
		const text = await response.text()
		const read: unknown = text === '' ? null : JSON.parse(text)
		const wait = Number(response.headers.get('retry-after'))
		return {
			status: response.status,
			body: read,
			...(Number.isFinite(wait) && wait > 0 ? { retryAfter: wait } : {}),
		}
	}
}

/** What the plugin asks RevenueCat. */
export interface RevenueCatClient {
	/** A customer's subscriptions, in both environments. */
	subscriptions(customer: string): Promise<readonly Subscription[]>
	purchases(customer: string): Promise<readonly Purchase[]>
	/** A customer's events newer than `after`, newest first. */
	events(
		customer: string,
		environment: Environment,
		after: string | null,
	): Promise<readonly CustomerEvent[]>
	products(): Promise<readonly StoreProduct[]>
	entitlements(): Promise<readonly Entitlement[]>
	/** A single-use link, or null when the store has none. */
	managementUrl(subscription: string): Promise<string | null>
	cancel(subscription: string): Promise<void>
	grant(customer: string, entitlement: string, until: Date): Promise<void>
	revoke(customer: string, entitlement: string): Promise<void>
	/** Deletes the customer; one RevenueCat lacks is already gone. */
	deleteCustomer(customer: string): Promise<void>
}

const attempts = 3
// A wait longer than this fails the call: its job retries later.
const longest = 60

const pause = (seconds: number) =>
	new Promise((resolve) => setTimeout(resolve, seconds * 1000))

const parse = <T>(schema: z.ZodType<T>, body: unknown, path: string): T => {
	const read = schema.safeParse(body)
	if (read.success) return read.data
	throw new Error(
		`RevenueCat's answer to ${path} is not what the plugin reads: ${read.error.message}`,
	)
}
const customer = (id: string) => `/customers/${encodeURIComponent(id)}`
const subscription = (id: string) => `/subscriptions/${encodeURIComponent(id)}`

/** The client of a project, reached with `secret`. */
export function revenueCat(
	projectId: string,
	secret: string,
): RevenueCatClient {
	const transport = fakes.get(secret) ?? remote(projectId, secret)
	// `absent`: the status that answers undefined, as a 404 for a customer
	// RevenueCat lacks.
	const send = async (call: Call, absent?: 404 | 409) => {
		for (let attempt = 1; ; attempt += 1) {
			let answer: Answer
			try {
				answer = await transport(call)
			} catch (error) {
				throw unavailable(error)
			}
			const { status, body } = answer
			if (status < 300) return body
			if (status === absent) return undefined
			const read = failure.safeParse(body)
			const backoff = read.data?.backoff_ms ?? 0
			const wait = answer.retryAfter ?? backoff / 1000
			// Busy, locked by a concurrent call, or said worth retrying.
			const busy =
				status === 429 || status === 423 || read.data?.retryable === true
			if (busy && attempt < attempts && wait <= longest) {
				await pause(wait)
				continue
			}
			const said = read.data?.message ?? 'no message'
			const error = new Error(
				`RevenueCat answered ${String(status)} to ${call.method} ${call.path}: ${said}`,
			)
			if (busy || status >= 500) throw unavailable(error)
			throw error
		}
	}
	// Each page of a list, up to `stop`'s item, which it leaves out.
	const list = async <T extends { readonly id: string }>(
		schema: z.ZodType<{
			readonly items: readonly T[]
			readonly next_page: string | null
		}>,
		path: string,
		query: Readonly<Record<string, string>> = {},
		stop: string | null = null,
	): Promise<readonly T[]> => {
		const items: T[] = []
		let after: string | null = null
		for (;;) {
			const call: Call = {
				method: 'GET',
				path,
				query: {
					...query,
					limit: '100',
					...(after === null ? {} : { starting_after: after }),
				},
			}
			const body = await send(call, 404)
			if (body === undefined) return items
			const page = parse(schema, body, path)
			for (const item of page.items) {
				if (item.id === stop) return items
				items.push(item)
			}
			const last = page.items.at(-1)
			if (page.next_page === null || last === undefined) return items
			after = last.id
		}
	}
	return {
		subscriptions: async (id) => {
			const listed = await list(
				pages.subscriptions,
				`${customer(id)}/subscriptions`,
			)
			// A subscription embeds the first page of its entitlements only.
			const whole = async ({ moreEntitlements, ...one }: Listed) => {
				if (!moreEntitlements) return one
				const path = `${subscription(one.id)}/entitlements`
				const all = await list(pages.entitlements, path)
				return { ...one, entitlements: all.map((item) => item.lookup_key) }
			}
			return Promise.all(listed.map(whole))
		},
		purchases: (id) => list(pages.purchases, `${customer(id)}/purchases`),
		events: (id, environment, after) =>
			list(pages.events, `${customer(id)}/events`, { environment }, after),
		products: () => list(pages.products, '/products'),
		entitlements: () => list(pages.entitlements, '/entitlements'),
		managementUrl: async (id) => {
			const path = `${subscription(id)}/authenticated_management_url`
			const body = await send({ method: 'GET', path }, 404)
			return body === undefined
				? null
				: parse(managementUrl, body, path).management_url
		},
		cancel: async (id) => {
			await send({
				method: 'POST',
				path: `${subscription(id)}/actions/cancel`,
			})
		},
		grant: async (id, entitlement, until) => {
			const path = `${customer(id)}/actions/grant_entitlement`
			const body = { entitlement_id: entitlement, expires_at: until.getTime() }
			const call: Call = { method: 'POST', path, body }
			if ((await send(call, 404)) !== undefined) return
			// A payer that never opened the app is no customer yet (D-465);
			// a 409 says a concurrent call or the app created it meanwhile.
			await send({ method: 'POST', path: '/customers', body: { id } }, 409)
			await send(call)
		},
		revoke: async (id, entitlement) => {
			const path = `${customer(id)}/actions/revoke_granted_entitlement`
			const body = { entitlement_id: entitlement }
			// A customer RevenueCat does not know holds no grant.
			await send({ method: 'POST', path, body }, 404)
		},
		deleteCustomer: async (id) => {
			await send({ method: 'DELETE', path: customer(id) }, 404)
		},
	}
}
