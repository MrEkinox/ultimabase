// RevenueCat's API v2 as the client reaches it (D-457 point 1, D-460 point
// 4): the request `fetch` sends, the pages of a list, a 429 that waits, and
// the errors a job retries or a caller reads.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Answer, Call } from './client.ts'
import { addFake, revenueCat } from './client.ts'

afterEach(() => {
	vi.unstubAllGlobals()
	vi.useRealTimers()
})

let fakes = 0
/** A client whose calls `answer` answers; returns it and its calls. */
function clientOf(answer: (call: Call) => Answer | Promise<Answer>) {
	fakes += 1
	const secret = `sk_client_${String(fakes)}`
	const calls: Call[] = []
	addFake(secret, async (call) => {
		calls.push(call)
		return answer(call)
	})
	return { client: revenueCat('projtest', secret), calls }
}

const product = (n: number) => ({
	id: `prod${String(n)}`,
	store_identifier: `store${String(n)}`,
	type: 'subscription',
	state: 'active',
})
const event = (id: string) => ({
	id,
	type: 'RENEWAL',
	body: { environment: 'PRODUCTION' },
})
const page = (items: readonly unknown[], next: string | null) => ({
	status: 200,
	body: { object: 'list', items, next_page: next },
})
const failure = (message: string, more: object = {}) => ({
	type: 'error',
	message,
	...more,
})

// A listed subscription whose embedded entitlements go on at `next`.
const listed = (id: string, next: string | null) => ({
	id,
	customer_id: 'ada',
	product_id: 'prod1',
	starts_at: 0,
	current_period_ends_at: null,
	ends_at: null,
	gives_access: true,
	auto_renewal_status: 'will_renew',
	status: 'active',
	entitlements: {
		object: 'list',
		items: [{ lookup_key: 'pro' }],
		next_page: next,
	},
	environment: 'production',
	store: 'app_store',
	store_subscription_identifier: `tx_${id}`,
	management_url: null,
})

describe('the request to RevenueCat', () => {
	it('sends the key, the query and the JSON body to the project’s path', async () => {
		const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
			async () =>
				new Response(JSON.stringify({ object: 'customer', id: 'ada' }), {
					status: 200,
				}),
		)
		vi.stubGlobal('fetch', fetch)
		const client = revenueCat('proj1', 'sk_real')
		await client.revoke('ada/1', 'entl1')
		const [url, init] = fetch.mock.calls[0] ?? []
		expect(url).toBe(
			'https://api.revenuecat.com/v2/projects/proj1/customers/ada%2F1/actions/revoke_granted_entitlement',
		)
		expect(init).toMatchObject({
			method: 'POST',
			headers: {
				authorization: 'Bearer sk_real',
				'content-type': 'application/json',
			},
			body: JSON.stringify({ entitlement_id: 'entl1' }),
		})
		fetch.mockImplementation(
			async () => new Response(JSON.stringify(page([], null).body)),
		)
		await client.events('ada', 'sandbox', null)
		expect(fetch.mock.calls[1]?.[0]).toBe(
			'https://api.revenuecat.com/v2/projects/proj1/customers/ada/events?environment=sandbox&limit=100',
		)
		expect(fetch.mock.calls[1]?.[1]).not.toHaveProperty('body')
	})

	it('waits for Retry-After on a 429, then reads the answer', async () => {
		let sent = 0
		vi.stubGlobal('fetch', async () => {
			sent += 1
			return sent === 1
				? new Response('', { status: 429, headers: { 'retry-after': '0.01' } })
				: new Response('', { status: 200 })
		})
		await revenueCat('proj1', 'sk_real').cancel('sub1')
		expect(sent).toBe(2)
	})

	it('answers PAYMENT_UNAVAILABLE when RevenueCat is unreachable', async () => {
		vi.stubGlobal('fetch', async () => {
			throw new TypeError('fetch failed')
		})
		await expect(
			revenueCat('proj1', 'sk_real').cancel('sub1'),
		).rejects.toMatchObject({ code: 'PAYMENT_UNAVAILABLE' })
	})
})

describe('a list', () => {
	it('reads every page, after the last item of the one before', async () => {
		const all = Array.from({ length: 150 }, (_, n) => product(n))
		const { client, calls } = clientOf(({ query = {} }) => {
			const after = query['starting_after']
			const start =
				after === undefined ? 0 : all.findIndex((one) => one.id === after) + 1
			const items = all.slice(start, start + 100)
			return page(items, start + 100 < all.length ? 'next' : null)
		})
		expect((await client.products()).map(({ id }) => id)).toStrictEqual(
			all.map(({ id }) => id),
		)
		expect(calls.map(({ query }) => query)).toStrictEqual([
			{ limit: '100' },
			{ limit: '100', starting_after: 'prod99' },
		])
	})

	it('stops at the item a sync read last, which it leaves out', async () => {
		const { client } = clientOf(() =>
			page([event('evt3'), event('evt2'), event('evt1')], 'next'),
		)
		const read = await client.events('ada', 'production', 'evt2')
		expect(read.map(({ id }) => id)).toStrictEqual(['evt3'])
	})

	it("reads the rest of a subscription's entitlements past its embedded page", async () => {
		const { client, calls } = clientOf(({ path }) =>
			path.endsWith('/entitlements')
				? page(
						[
							{ id: 'entl1', lookup_key: 'pro' },
							{ id: 'entl2', lookup_key: 'extra' },
						],
						null,
					)
				: page([listed('sub1', 'next'), listed('sub2', null)], null),
		)
		const read = await client.subscriptions('ada')
		expect(read.map(({ entitlements }) => entitlements)).toStrictEqual([
			['pro', 'extra'],
			['pro'],
		])
		expect(read[0]).not.toHaveProperty('moreEntitlements')
		expect(calls.map(({ path }) => path)).toStrictEqual([
			'/customers/ada/subscriptions',
			'/subscriptions/sub1/entitlements',
		])
	})

	it('reads a purchase status RevenueCat adds later as unknown', async () => {
		const { client } = clientOf(() =>
			page(
				[
					{
						id: 'pur1',
						customer_id: 'ada',
						product_id: 'prod1',
						purchased_at: 0,
						quantity: 1,
						status: 'revoked',
						environment: 'production',
						store: 'app_store',
						store_purchase_identifier: 'tx1',
					},
				],
				null,
			),
		)
		expect(await client.purchases('ada')).toMatchObject([
			{ id: 'pur1', status: 'unknown' },
		])
	})

	it('is empty for a customer RevenueCat does not know', async () => {
		const { client } = clientOf(() => ({ status: 404, body: failure('No.') }))
		expect(await client.subscriptions('stranger')).toStrictEqual([])
		expect(await client.managementUrl('sub1')).toBeNull()
		await expect(client.deleteCustomer('stranger')).resolves.toBeUndefined()
	})

	it('refuses an answer it cannot read, naming the path', async () => {
		const { client } = clientOf(() => ({ status: 200, body: { items: 'no' } }))
		await expect(client.products()).rejects.toThrow(
			/^RevenueCat's answer to \/products is not what the plugin reads: /u,
		)
	})
})

describe('an error', () => {
	it('retries a 429 by its backoff, at most three times', async () => {
		const busy = { status: 429, body: failure('Slow down.', { backoff_ms: 1 }) }
		const { client, calls } = clientOf(() => busy)
		await expect(client.cancel('sub1')).rejects.toMatchObject({
			code: 'PAYMENT_UNAVAILABLE',
			cause: new Error(
				'RevenueCat answered 429 to POST /subscriptions/sub1/actions/cancel: Slow down.',
			),
		})
		expect(calls).toHaveLength(3)
	})

	it('retries a lock and an answer RevenueCat says to retry', async () => {
		const answers: Answer[] = [
			{ status: 423, body: failure('Locked.', { backoff_ms: 1 }) },
			{ status: 500, body: failure('Busy.', { retryable: true }) },
			{ status: 200, body: {} },
		]
		const { client, calls } = clientOf(
			() => answers.shift() ?? { status: 500, body: null },
		)
		await client.cancel('sub1')
		expect(calls).toHaveLength(3)
	})

	it('is PAYMENT_UNAVAILABLE when the lock stays', async () => {
		const locked = { status: 423, body: failure('Locked.', { backoff_ms: 1 }) }
		const { client, calls } = clientOf(() => locked)
		await expect(client.cancel('sub1')).rejects.toMatchObject({
			code: 'PAYMENT_UNAVAILABLE',
		})
		expect(calls).toHaveLength(3)
	})

	it('grants to a customer another call created meanwhile', async () => {
		const answers: Answer[] = [
			{ status: 404, body: failure('No customer.') },
			{ status: 409, body: failure('The customer already exists.') },
			{ status: 201, body: {} },
		]
		const { client, calls } = clientOf(
			() => answers.shift() ?? { status: 500, body: null },
		)
		await client.grant('ada', 'premium', new Date(Date.now() + 60_000))
		expect(calls.map(({ path }) => path)).toStrictEqual([
			'/customers/ada/actions/grant_entitlement',
			'/customers',
			'/customers/ada/actions/grant_entitlement',
		])
	})

	it('fails a 429 that asks for more than a minute at once', async () => {
		const { client, calls } = clientOf(() => ({
			status: 429,
			body: failure('Later.'),
			retryAfter: 61,
		}))
		await expect(client.cancel('sub1')).rejects.toMatchObject({
			code: 'PAYMENT_UNAVAILABLE',
		})
		expect(calls).toHaveLength(1)
	})

	it('is PAYMENT_UNAVAILABLE on a 5xx, and a bug on a 4xx', async () => {
		const answers: Answer[] = [
			{ status: 503, body: null },
			{ status: 400, body: failure('entitlement_id is required.') },
		]
		const { client } = clientOf(
			() => answers.shift() ?? { status: 200, body: {} },
		)
		await expect(client.cancel('sub1')).rejects.toMatchObject({
			code: 'PAYMENT_UNAVAILABLE',
			cause: new Error(
				'RevenueCat answered 503 to POST /subscriptions/sub1/actions/cancel: no message',
			),
		})
		const refused = client.revoke('ada', 'entl1')
		await expect(refused).rejects.toThrow(
			'RevenueCat answered 400 to POST /customers/ada/actions/revoke_granted_entitlement: entitlement_id is required.',
		)
		await expect(refused).rejects.not.toHaveProperty('code')
	})
})

describe('a grant', () => {
	it('creates the customer RevenueCat lacks, then grants', async () => {
		let known = false
		const { client, calls } = clientOf(({ path }) => {
			if (path === '/customers') {
				known = true
				return { status: 201, body: { id: 'ada' } }
			}
			return known ? { status: 200, body: {} } : { status: 404, body: null }
		})
		const until = new Date(Date.now() + 60_000)
		await client.grant('ada', 'entl1', until)
		expect(
			calls.map(({ method, path, body }) => ({ method, path, body })),
		).toStrictEqual([
			{
				method: 'POST',
				path: '/customers/ada/actions/grant_entitlement',
				body: { entitlement_id: 'entl1', expires_at: until.getTime() },
			},
			{ method: 'POST', path: '/customers', body: { id: 'ada' } },
			{
				method: 'POST',
				path: '/customers/ada/actions/grant_entitlement',
				body: { entitlement_id: 'entl1', expires_at: until.getTime() },
			},
		])
	})
})
