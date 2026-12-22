// What a subscription cost when no event names its own transaction (D-465
// point 5): the newest payment of its product, store and environment.
import { expect, it } from 'vitest'
import type { Read } from './amounts.ts'
import { newestOf } from './amounts.ts'
import { event } from './test/app.ts'

const paid = (store: string, price: number) =>
	event('ada', 'RENEWAL', {
		product_id: 'pro_month',
		store,
		currency: 'EUR',
		price_in_purchased_currency: price,
	})

it('reads the payments of its store and environment only', () => {
	const read: readonly Read[] = [
		{
			environment: 'production',
			events: [paid('APP_STORE', 10), paid('PLAY_STORE', 20)],
		},
		{ environment: 'sandbox', events: [paid('APP_STORE', 30)] },
	]
	const amount = (environment: Read['environment'], store: string) =>
		newestOf(read, environment, store, 'pro_month', null)?.amount
	expect(amount('production', 'app_store')).toBe(1000)
	expect(amount('production', 'play_store')).toBe(2000)
	expect(amount('sandbox', 'app_store')).toBe(3000)
	expect(amount('sandbox', 'play_store')).toBeUndefined()
})
