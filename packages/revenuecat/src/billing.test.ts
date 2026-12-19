// The billing models (D-459): `defineSubscription` and `definePurchase`
// add the plugin's fields to the application's, and refuse, naming the
// model, a definition the plugin could not fill.
import { httpPlugin } from '@ultimabase/http'
import { jobsPlugin } from '@ultimabase/jobs'
import { defineApp, defineEnum, memory } from 'ultimabase'
import { describe, expect, it } from 'vitest'
import { definePurchase, defineSubscription } from './billing.ts'
import { revenueCatPlugin } from './plugin.ts'
import { User } from './test/app.ts'

/** An application of a subscription model with `fields`. */
const started = (fields: unknown) => () =>
	defineApp({
		database: memory(),
		models: [
			User,
			// @ts-expect-error: the fields under test are wrong.
			defineSubscription({ name: 'Sub', payer: () => User, fields }),
		],
		plugins: [
			httpPlugin(),
			jobsPlugin({ jobs: [] }),
			revenueCatPlugin({ projectId: 'proj1', keys: undefined, products: [] }),
		],
	})
/** A definition its types refuse. */
const wrong = (define: Function, definition: unknown) => () => {
	Reflect.apply(define, undefined, [definition])
}

describe('the billing models', () => {
	it('refuse a payer that is no thunk, an option that is no enum, or none they take', () => {
		expect(wrong(defineSubscription, { name: 'Sub', payer: User })).toThrow(
			'defineSubscription(Sub): payer is () => its model.',
		)
		expect(
			wrong(definePurchase, {
				name: 'Buy',
				payer: () => User,
				product: ['gemPack'],
			}),
		).toThrow('definePurchase(Buy): product is a defineEnum.')
		expect(
			wrong(definePurchase, {
				name: 'Buy',
				payer: () => User,
				price: defineEnum('Price', ['monthly']),
			}),
		).toThrow(/^Buy: the definition takes no price;/u)
	})

	it('refuse own fields that are no object, or one the plugin adds', () => {
		expect(started(() => null)).toThrow(
			'defineSubscription(Sub): fields returns an object.',
		)
		expect(
			started((f: { string: () => unknown }) => ({ status: f.string() })),
		).toThrow(
			'defineSubscription(Sub): status is a field defineSubscription adds.',
		)
	})
})
