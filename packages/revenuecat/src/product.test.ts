// The catalog's values (D-458): a subscription's prices and a product paid
// once, each named by its store ids; a definition RevenueCat could not
// match is refused, naming the product.
import { defineCredit } from '@ultimabase/credits'
import { describe, expect, it } from 'vitest'
import { defineProduct } from './product.ts'

const gems = defineCredit({ key: 'gems' })

/** `defineProduct` of a definition its types refuse. */
const wrong = (definition: unknown) => () =>
	// @ts-expect-error: the definition under test is wrong.
	defineProduct(definition)
const prices = (value: unknown) => wrong({ key: 'pro', prices: value })
const pack = (ids: unknown, gives?: unknown) =>
	wrong({ key: 'pack', ids, gives })

describe('defineProduct', () => {
	it('declares a subscription by its prices, and a pack by its ids', () => {
		const pro = defineProduct({
			key: 'pro',
			prices: {
				monthly: { ids: ['pro_month', 'pro_month_v2'], gives: [gems(100)] },
				yearly: { ids: ['pro_year'] },
			},
		})
		expect(pro).toStrictEqual({
			key: 'pro',
			prices: {
				monthly: {
					ids: ['pro_month', 'pro_month_v2'],
					gives: [{ credit: 'gems', amount: 100 }],
				},
				yearly: { ids: ['pro_year'] },
			},
		})
		expect(Object.isFrozen(pro)).toBe(true)
		expect(defineProduct({ key: 'poster', ids: ['poster'] })).toStrictEqual({
			key: 'poster',
			ids: ['poster'],
			gives: [],
		})
	})

	it('refuses a product that is neither, or both', () => {
		expect(wrong({ key: 'pro' })).toThrow(
			'defineProduct(pro): a product has either prices, for a subscription, or ids, paid once.',
		)
		expect(
			wrong({ key: 'pro', prices: { monthly: { ids: ['a'] } }, ids: ['b'] }),
		).toThrow('defineProduct(pro): a product has either prices')
		expect(
			wrong({
				key: 'pro',
				prices: { monthly: { ids: ['a'] } },
				gives: [gems(1)],
			}),
		).toThrow(
			"defineProduct(pro): a subscription's gives goes in each of its prices.",
		)
		expect(wrong({ key: 'pro', name: 'Pro', ids: ['a'] })).toThrow(
			'defineProduct(pro) takes no name.',
		)
		expect(wrong({ key: 'a b', ids: ['a'] })).toThrow(
			'defineProduct: "a b" is not a key: letters, digits, - and _ only.',
		)
	})

	it('refuses prices that are none, or a price it cannot read', () => {
		expect(prices('monthly')).toThrow(
			'defineProduct(pro): prices holds the prices by name.',
		)
		expect(prices({})).toThrow(
			'defineProduct(pro): prices holds at least one price.',
		)
		expect(prices({ 'per month': { ids: ['a'] } })).toThrow(
			'defineProduct(pro): "per month" is not a key',
		)
		expect(prices({ monthly: { ids: ['a'], amount: 9_90 } })).toThrow(
			'defineProduct(pro).monthly takes no amount.',
		)
		expect(
			prices({
				monthly: { ids: ['a'], gives: [{ credit: 'gems', amount: 0 }] },
			}),
		).toThrow(
			'defineProduct(pro).monthly gives gems: 0 is not a positive integer.',
		)
	})

	it('refuses ids that are none, not names, or one twice', () => {
		const lists =
			"defineProduct(pack): ids lists the store product ids, as ['gems_500']."
		expect(pack([])).toThrow(lists)
		expect(pack('gems_500')).toThrow(lists)
		expect(pack([' '])).toThrow(lists)
		expect(pack([500])).toThrow(lists)
		expect(pack(['gems_500', 'gems_500'])).toThrow(
			'defineProduct(pack): ids names gems_500 twice.',
		)
	})

	it('refuses credits it cannot give', () => {
		const lists = 'defineProduct(pack): gives lists credits, as [gems(500)].'
		expect(pack(['a'], gems(5))).toThrow(lists)
		expect(pack(['a'], [null])).toThrow(lists)
		expect(pack(['a'], [{ amount: 5 }])).toThrow(lists)
		for (const amount of [0, -1, 1.5, '5']) {
			expect(pack(['a'], [{ credit: 'gems', amount }])).toThrow(
				`defineProduct(pack) gives gems: ${String(amount)} is not a positive integer.`,
			)
		}
		expect(pack(['a'], [gems(1), gems(2)])).toThrow(
			'defineProduct(pack): gives gems twice.',
		)
	})
})
