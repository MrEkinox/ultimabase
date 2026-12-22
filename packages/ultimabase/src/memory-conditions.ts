// How `memory()` tests a condition, with SQL's three-valued logic: `null` is
// unknown, as PostgreSQL compares it (D-94).
import type { Condition, Filter } from './adapter.ts'
import { jsonPath } from './memory-json.ts'
import { compareValues, lower, same, text } from './memory-values.ts'

export type Truth = boolean | null

export function and(truths: readonly Truth[]): Truth {
	if (truths.includes(false)) return false
	return truths.includes(null) ? null : true
}

export function or(truths: readonly Truth[]): Truth {
	if (truths.includes(true)) return true
	return truths.includes(null) ? null : false
}

/** `and` of two truths, folded without a list: a live flush tests many rows. */
export const both = (a: Truth, b: Truth): Truth =>
	a === false || b === false ? false : a === null || b === null ? null : true

/** `or` of two truths, folded without a list. */
export const either = (a: Truth, b: Truth): Truth =>
	a === true || b === true ? true : a === null || b === null ? null : false

export function not(truth: Truth): Truth {
	return truth === null ? null : !truth
}

export function isFilters(
	value: Condition | readonly Filter[],
): value is readonly Filter[] {
	return Array.isArray(value)
}

/** Each `in` list as a set, once per list and case (D-328). */
const exact = new WeakMap<object, Set<unknown>>()
const lowered = new WeakMap<object, Set<unknown>>()

/**
 * Whether `value` is in `raw`: a write or a live flush tests many rows
 * against one list, so a text, a number or a boolean, finite as the kernel
 * keeps it, looks it up (D-328).
 */
function among(value: unknown, raw: unknown, insensitive: boolean): Truth {
	const list: readonly unknown[] = Array.isArray(raw) ? raw : []
	if (list.length === 0) return false
	if (value === null) return null
	if (typeof value === 'object') {
		return list.some((item) => same(value, insensitive ? lower(item) : item))
	}
	const cache = insensitive ? lowered : exact
	let items = cache.get(list)
	if (items === undefined) {
		items = new Set(insensitive ? list.map(lower) : list)
		cache.set(list, items)
	}
	return items.has(value)
}

export function scalar(
	stored: unknown,
	condition: Condition,
	sorted: (value: unknown) => unknown,
): Truth {
	if (condition.path !== undefined) return jsonPath(stored, condition)
	let all: Truth = true
	const push = (truth: Truth): void => {
		all = both(all, truth)
	}
	const known = stored !== null
	const insensitive = condition.mode === 'insensitive'
	const value = insensitive ? lower(stored) : stored
	let operator: keyof Condition
	for (operator in condition) {
		const raw: unknown = condition[operator]
		if (raw === undefined || operator === 'mode') continue
		if (operator === 'in' || operator === 'notIn') {
			const found = among(value, raw, insensitive)
			push(operator === 'in' ? found : not(found))
			continue
		}
		const operand: unknown = !insensitive
			? raw
			: Array.isArray(raw)
				? raw.map((item: unknown) => lower(item))
				: lower(raw)
		if (operator === 'equals' || operator === 'not') {
			const equal =
				operand === null ? !known : known ? same(value, operand) : null
			push(operator === 'equals' ? equal : not(equal))
		} else if (!known) {
			push(null)
		} else if (operator.startsWith('has') || operator === 'isEmpty') {
			const items: readonly unknown[] = Array.isArray(value) ? value : []
			const wanted: readonly unknown[] = Array.isArray(operand)
				? operand
				: [operand]
			const holds = (item: unknown): boolean => items.includes(item)
			push(
				operator === 'isEmpty'
					? (items.length === 0) === operand
					: operator === 'hasEvery'
						? wanted.every(holds)
						: wanted.some(holds),
			)
		} else if (operator === 'contains') {
			push(text(value, operand, (a, b) => a.includes(b)))
		} else if (operator === 'startsWith') {
			push(text(value, operand, (a, b) => a.startsWith(b)))
		} else if (operator === 'endsWith') {
			push(text(value, operand, (a, b) => a.endsWith(b)))
		} else {
			const order = compareValues(sorted(value), sorted(operand))
			if (operator === 'lt') push(order < 0)
			else if (operator === 'lte') push(order <= 0)
			else if (operator === 'gt') push(order > 0)
			else push(order >= 0)
		}
	}
	return all
}
