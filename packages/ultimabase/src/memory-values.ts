// How `memory()` compares and copies values, as PostgreSQL would (D-94).
import type { SchemaField, Sort } from './adapter.ts'
import { unitsOf } from './decimal.ts'
import { isObject } from './query-where.ts'

/** Equality as PostgreSQL's: `-0` is `0`, json keys come in any order. */
export function same(a: unknown, b: unknown): boolean {
	if (a === b) return true
	if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime()
	if (Array.isArray(a) && Array.isArray(b))
		return (
			a.length === b.length && a.every((item, index) => same(item, b[index]))
		)
	if (isObject(a) && isObject(b)) {
		const keys = Object.keys(a)
		return (
			keys.length === Object.keys(b).length &&
			keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]))
		)
	}
	return a === b
}

/** A surrogate sorts above U+FFFF, as the code point it is part of. */
const weight = (unit: number): number => {
	if (unit >= 0xd8_00 && unit <= 0xdf_ff) return unit + 0x20_00
	return unit >= 0xe0_00 ? unit - 0x8_00 : unit
}

/** A value as it sorts: a decimal as its units, by value (D-145). */
export const sortable = (
	value: unknown,
	field: SchemaField | undefined,
): unknown =>
	field?.kind === 'scalar' &&
	field.type === 'decimal' &&
	typeof value === 'string'
		? unitsOf(value, field.scale ?? 0)
		: value

/**
 * Strings compare by code point, as PostgreSQL's `C` collation (D-94);
 * dates, numbers and booleans by their number, a decimal's units exactly.
 * Json values are not sorted.
 */
export function compareValues(a: unknown, b: unknown): number {
	if (typeof a === 'bigint' && typeof b === 'bigint') {
		return a < b ? -1 : a > b ? 1 : 0
	}
	if (typeof a === 'string' && typeof b === 'string') {
		const shared = Math.min(a.length, b.length)
		for (let index = 0; index < shared; index++) {
			const left = a.charCodeAt(index)
			const right = b.charCodeAt(index)
			if (left !== right) return weight(left) - weight(right)
		}
		return a.length - b.length
	}
	return Number(a) - Number(b)
}

/**
 * `null` sorts as `nulls` says, by default last ascending and first
 * descending, as in PostgreSQL (D-149).
 */
export function compareKeys(
	a: readonly unknown[],
	b: readonly unknown[],
	order: readonly Sort[],
): number {
	// No `entries()`: a live window compares keys on each change it places.
	let at = -1
	for (const { direction, nulls } of order) {
		at += 1
		const left = a[at] ?? null
		const right = b[at] ?? null
		if (left === null || right === null) {
			if (left === right) continue
			const last =
				(nulls ?? (direction === 'asc' ? 'last' : 'first')) === 'last'
			return (left === null) === last ? 1 : -1
		}
		const result = compareValues(left, right)
		if (result !== 0) return direction === 'asc' ? result : -result
	}
	return 0
}

/** A stored value the caller may change without changing the store. */
export function copy(value: unknown): unknown {
	if (value instanceof Date) return new Date(value.getTime())
	return typeof value === 'object' && value !== null
		? structuredClone(value)
		: value
}

/** A text operator; the `where` check lets only strings reach it. */
export function text(
	value: unknown,
	operand: unknown,
	test: (value: string, operand: string) => boolean,
): boolean {
	return (
		typeof value === 'string' &&
		typeof operand === 'string' &&
		test(value, operand)
	)
}

/** A string lowered for `mode: 'insensitive'` (D-140), any other value as is. */
export const lower = (value: unknown): unknown =>
	typeof value === 'string' ? value.toLowerCase() : value
