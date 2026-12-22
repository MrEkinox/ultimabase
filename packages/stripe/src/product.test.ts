// The catalog's values (D-372): a product is a subscription or a one-time
// product; it refuses, naming itself, what Stripe would refuse.
import { describe, expect, expectTypeOf, it } from 'vitest'
import { defineCredit } from './index.ts'
import type { Amount } from './amounts.ts'
import type { Product } from './product.ts'
import { defineProduct } from './product.ts'

const blueGems = defineCredit({ key: 'blueGems' })

/** `defineProduct` of a definition its types refuse. */
const wrong = (definition: unknown) => () =>
	// @ts-expect-error: the definition under test is wrong.
	defineProduct(definition)

/** A subscription of `prices`. */
const prices = (value: unknown) =>
	wrong({ key: 'pro', name: 'Pro', prices: value })

/** A one-time product of `price` that gives `gives`. */
const oneTime = (price: unknown, gives?: unknown) =>
	wrong({ key: 'gems', name: 'Gems', price, gives })
const pinkGems = defineCredit({ key: 'pinkGems' })

describe('defineProduct', () => {
	it('declares a subscription with its recurring prices', () => {
		const pro = defineProduct({
			key: 'pro',
			name: 'Pro',
			taxCode: 'txcd_10103000',
			prices: {
				monthly: { amount: 9_90, every: 'month', trialDays: 1 },
				quarterly: { amount: 27_00, every: 'month', everyCount: 3 },
				yearly: { amount: 99_00, every: 'year', trialDays: 730 },
			},
		})
		expect(pro).toEqual({
			key: 'pro',
			name: 'Pro',
			taxCode: 'txcd_10103000',
			prices: {
				monthly: { amount: 9_90, every: 'month', trialDays: 1 },
				quarterly: { amount: 27_00, every: 'month', everyCount: 3 },
				yearly: { amount: 99_00, every: 'year', trialDays: 730 },
			},
		})
		expect(Object.isFrozen(pro)).toBe(true)
		expectTypeOf(pro.key).toEqualTypeOf<'pro'>()
		expectTypeOf<keyof typeof pro.prices>().toEqualTypeOf<
			'monthly' | 'quarterly' | 'yearly'
		>()
	})

	it('declares a one-time product and the credits it gives', () => {
		const gems = defineProduct({
			key: 'gems500',
			name: '500 blue gems',
			price: { amount: 4_99 },
			gives: [blueGems(500), pinkGems(10)],
		})
		expect(gems).toEqual({
			key: 'gems500',
			name: '500 blue gems',
			price: { amount: 4_99 },
			gives: [
				{ credit: 'blueGems', amount: 500 },
				{ credit: 'pinkGems', amount: 10 },
			],
		})
		expect(
			defineProduct({ key: 'setup', name: 'Setup', price: { amount: 50_00 } }),
		).toEqual({
			key: 'setup',
			name: 'Setup',
			price: { amount: 50_00 },
			gives: [],
		})
	})

	it('keeps the type an amount is written in, one or several currencies', () => {
		const one = defineProduct({
			key: 'pro',
			name: 'Pro',
			prices: { monthly: { amount: 9_90, every: 'month' } },
		})
		const several = defineProduct({
			key: 'max',
			name: 'Max',
			prices: {
				monthly: { amount: { eur: 19_90, gbp: 17_90 }, every: 'month' },
				yearly: { amount: { eur: 199_00, gbp: 179_00 }, every: 'year' },
			},
		})
		const pack = defineProduct({
			key: 'pack',
			name: 'Pack',
			price: { amount: { eur: 4_90, jpy: 800 } },
		})
		// As before D-471: a number is read as a number.
		expectTypeOf(one.prices.monthly.amount).toEqualTypeOf<number>()
		expectTypeOf(one).toExtend<Product>()
		expectTypeOf(several.prices.yearly.amount).toEqualTypeOf<{
			readonly eur: number
			readonly gbp: number
		}>()
		expectTypeOf(pack.price.amount.jpy).toEqualTypeOf<number>()
		expectTypeOf(several).not.toExtend<Product>()
		expectTypeOf(several).toExtend<Product<Amount>>()
		expect(several.prices.monthly.amount).toStrictEqual({
			eur: 19_90,
			gbp: 17_90,
		})
		expect(pack.price.amount).toStrictEqual({ eur: 4_90, jpy: 800 })
	})

	it('refuses a product that is neither, or both', () => {
		expect(() =>
			// @ts-expect-error: a product has prices or a price.
			defineProduct({ key: 'pro', name: 'Pro' }),
		).toThrow(
			'defineProduct(pro): a product has either prices, recurring, or one price, paid once.',
		)
		expect(() =>
			defineProduct({
				key: 'pro',
				name: 'Pro',
				// @ts-expect-error: not both.
				prices: { monthly: { amount: 9_90, every: 'month' } },
				price: { amount: 9_90 },
			}),
		).toThrow('defineProduct(pro): a product has either prices')
		expect(
			wrong({
				key: 'pro',
				name: 'Pro',
				prices: { monthly: { amount: 9_90, every: 'month' } },
				gives: [blueGems(1)],
			}),
		).toThrow('defineProduct(pro): gives goes with a one-time price.')
	})

	it('refuses a bad key, name or tax code', () => {
		// @ts-expect-error: a product is declared with an object.
		expect(() => defineProduct(null)).toThrow('defineProduct takes an object.')
		expect(() =>
			defineProduct({ key: 'pro.plus', name: 'Pro', price: { amount: 1 } }),
		).toThrow('defineProduct: "pro.plus" is not a key')
		expect(() =>
			defineProduct({ key: 'pro', name: ' ', price: { amount: 1 } }),
		).toThrow(
			'defineProduct(pro): name is what Checkout and the invoices show.',
		)
		expect(
			wrong({ key: 'pro', name: 'Pro', taxCode: 1, price: { amount: 1 } }),
		).toThrow('defineProduct(pro): taxCode is a Stripe Tax code')
		// A misspelt option is refused (D-370).
		expect(
			wrong({ key: 'pro', name: 'Pro', price: { amount: 1 }, tax: 'x' }),
		).toThrow('defineProduct(pro) takes no tax.')
	})

	it('refuses prices Stripe would refuse, naming the price', () => {
		expect(prices('monthly')).toThrow(
			'defineProduct(pro): prices holds the recurring prices by name.',
		)
		expect(prices({})).toThrow(
			'defineProduct(pro): prices holds at least one price.',
		)
		expect(prices({ 'a.b': { amount: 1, every: 'month' } })).toThrow(
			'defineProduct(pro): "a.b" is not a key',
		)
		expect(prices({ monthly: { amount: 9.9, every: 'month' } })).toThrow(
			"defineProduct(pro).monthly: the amount 9.9 is not a positive integer, in the currency's smallest unit.",
		)
		expect(prices({ monthly: { amount: 990, every: 'moon' } })).toThrow(
			"defineProduct(pro).monthly: every is 'day', 'week', 'month' or 'year'.",
		)
		expect(
			prices({ monthly: { amount: 990, every: 'month', everyCount: 37 } }),
		).toThrow(
			'defineProduct(pro).monthly: everyCount is an integer from 1 to 36.',
		)
		expect(
			prices({ weekly: { amount: 990, every: 'week', everyCount: 0 } }),
		).toThrow(
			'defineProduct(pro).weekly: everyCount is an integer from 1 to 156.',
		)
		expect(
			prices({ monthly: { amount: 990, every: 'month', trial: 7 } }),
		).toThrow('defineProduct(pro).monthly takes no trial.')
		for (const trialDays of [0, 731, 1.5]) {
			expect(
				prices({ monthly: { amount: 990, every: 'month', trialDays } }),
			).toThrow(
				'defineProduct(pro).monthly: trialDays is an integer from 1 to 730.',
			)
		}
		// The customer portal takes one price per interval of a product.
		expect(
			prices({
				monthly: { amount: 990, every: 'month' },
				cheaper: { amount: 490, every: 'month', everyCount: 1 },
			}),
		).toThrow(
			'defineProduct(pro): monthly and cheaper both bill every 1 month; a product has one price per interval.',
		)
	})

	it('refuses a currency or its amount Stripe would refuse, naming both', () => {
		expect(
			prices({ monthly: { amount: { eur: 990, GBP: 890 }, every: 'month' } }),
		).toThrow(
			'defineProduct(pro).monthly: the currency GBP is not a lowercase ISO code, as eur.',
		)
		expect(oneTime({ amount: { eur: 990, gbp: 0 } })).toThrow(
			"defineProduct(gems) in gbp: the amount 0 is not a positive integer, in the currency's smallest unit.",
		)
		expect(oneTime({ amount: null })).toThrow(
			'defineProduct(gems): the amount null is not a positive integer',
		)
	})

	it('refuses a one-time price or credits Stripe would refuse', () => {
		expect(oneTime({ amount: -1 })).toThrow(
			'defineProduct(gems): the amount -1 is not a positive integer',
		)
		expect(oneTime({ amount: 1, every: 'month' })).toThrow(
			'defineProduct(gems) takes no every.',
		)
		expect(oneTime({ amount: 1 }, blueGems(1))).toThrow(
			'defineProduct(gems): gives lists credits, as [blueGems(500)].',
		)
		expect(oneTime({ amount: 1 }, ['blueGems'])).toThrow(
			'defineProduct(gems): gives lists credits',
		)
		expect(oneTime({ amount: 1 }, [{ credit: 'blueGems', amount: 0 }])).toThrow(
			'defineProduct(gems) gives blueGems: the amount 0 is not a positive integer',
		)
		expect(oneTime({ amount: 1 }, [blueGems(1), blueGems(2)])).toThrow(
			'defineProduct(gems): gives blueGems twice.',
		)
	})
})
