// `defineCredit` (D-372): a kind of credit, a function of an amount.
import { describe, expect, expectTypeOf, it } from 'vitest'
import { defineCredit } from './index.ts'

const blueGems = defineCredit({ key: 'blueGems' })

describe('defineCredit', () => {
	it('gives an amount of the credit, a positive integer', () => {
		expect(blueGems.key).toBe('blueGems')
		expect(blueGems(500)).toEqual({ credit: 'blueGems', amount: 500 })
		expect(Object.isFrozen(blueGems(1))).toBe(true)
		expectTypeOf(blueGems(1).credit).toEqualTypeOf<'blueGems'>()
		expect(() => blueGems(0)).toThrow(
			'blueGems(0): an amount is a positive integer.',
		)
		expect(() => blueGems(1.5)).toThrow('blueGems(1.5)')
		expect(() => blueGems(Number.MAX_SAFE_INTEGER + 1)).toThrow('blueGems(')
	})

	it('refuses a definition that is not { key }', () => {
		// @ts-expect-error: a credit is declared with an object.
		expect(() => defineCredit('blueGems')).toThrow(
			'defineCredit takes an object.',
		)
		// @ts-expect-error: a credit has a key and nothing else.
		expect(() => defineCredit({ key: 'gold', name: 'Gold' })).toThrow(
			'defineCredit(gold) takes no name.',
		)
		expect(() => defineCredit({ key: 'blue.gems' })).toThrow(
			'defineCredit: "blue.gems" is not a key: letters, digits, - and _ only.',
		)
	})
})
