// A count (D-438): how many rows its view keeps, as the caller reads them;
// with `distinct`, how many different keys of those fields, where a `one`
// whose target the caller cannot read is one `null` key (D-421).
import type { Filter, GroupKey, Nested } from './adapter.ts'
import { fieldRule } from './access.ts'
import { typeOf } from './aggregate.ts'
import { InvalidQuery, Refused } from './errors.ts'
import type { Models, Scope } from './query-where.ts'
import {
	entries,
	fieldCondition,
	isInteger,
	isObject,
	modelOf,
	restricted,
} from './query-where.ts'
import type { FieldInfo, ModelInfo } from './schema.ts'

type Many = Extract<FieldInfo, { readonly kind: 'many' }>

/** What a count counts: its view's rows, or the keys of their `distinct`. */
export type Tally = {
	readonly count: Filter
	readonly distinct?: readonly GroupKey[]
}

/** Whether `field` is a count. */
export const isCount = (field: FieldInfo | undefined): field is Many =>
	field?.kind === 'many' && field.count === true

/** The fields of a count's `distinct`, which startup checked. */
const distinctNames = (field: FieldInfo): readonly string[] | undefined => {
	const names = field.options['distinct']
	return Array.isArray(names) ? names.map(String) : undefined
}

/** The key of `name` of `target` a count counts for the caller. */
function keyOf(
	target: ModelInfo,
	name: string,
	scope: Scope | undefined,
): GroupKey {
	const known = target.fields.get(name)
	if (known?.kind !== 'one') return { field: name }
	const where = scope?.readable(known.target)
	if (where === undefined) return { field: name }
	return { field: 'id', through: [{ relation: name, where }] }
}

/** What the count `field` of `model` counts for the caller. */
export function tally(
	models: Models,
	model: ModelInfo,
	field: Many,
	scope: Scope | undefined,
): Tally {
	const count = scope?.related(model, field) ?? {}
	const names = distinctNames(field)
	if (names === undefined) return { count }
	const target = modelOf(models, field.target)
	const distinct = names.map((name) => keyOf(target, name, scope))
	return { count, distinct }
}

/** A read's counts: `_count`'s relations, and the count fields (D-438). */
export function countRead(
	relations: ReadonlyMap<string, Filter>,
	tallies: ReadonlyMap<string, Tally>,
): Pick<Nested, 'count' | 'countDistinct'> {
	if (relations.size === 0 && tallies.size === 0) return {}
	const count = Object.fromEntries(relations)
	const distinct: { [name: string]: readonly GroupKey[] } = {}
	for (const [name, tallied] of tallies) {
		count[name] = tallied.count
		if (tallied.distinct !== undefined) distinct[name] = tallied.distinct
	}
	if (Object.keys(distinct).length === 0) return { count }
	return { count, countDistinct: distinct }
}

/**
 * An exists' sort key: the count of no key, `0` without a row and `1` with
 * one, so `false` sorts before `true` (D-438).
 */
export function kept(
	_models: Models,
	model: ModelInfo,
	field: Many,
	scope: Scope | undefined,
): Tally {
	return { count: scope?.related(model, field) ?? {}, distinct: [] }
}

/** A count's operand: an integer. */
const integerOperand = {
	type: 'number',
	check: (item: unknown, at: string): unknown => {
		if (isInteger(item)) return item
		throw new InvalidQuery(at, `${at} must be an integer.`)
	},
} as const

/**
 * The filter of a view read as a value, `undefined` for another relation:
 * an exists' whether its view keeps a row (D-246), a count's number (D-438).
 */
export function viewWhere(
	models: Models,
	model: ModelInfo,
	field: Extract<FieldInfo, { readonly kind: 'one' | 'many' }>,
	value: unknown,
	path: string,
	scope: Scope | undefined,
): Filter | undefined {
	if (field.kind !== 'many') return undefined
	if (field.exists === true) {
		if (typeof value !== 'boolean') {
			throw new InvalidQuery(path, `${path} must be a boolean.`)
		}
		const operator = value ? 'some' : 'none'
		const readable = scope?.related(model, field)
		const rows =
			readable === undefined
				? { [operator]: {} }
				: restricted(operator, {}, readable)
		return { [field.name]: rows }
	}
	if (field.count !== true) return undefined
	// A count is never `null`: no operator takes it (D-438).
	const operands: ReadonlyArray<readonly [string, unknown]> = isObject(value)
		? entries(value, path)
		: [['', value]]
	for (const [operator, operand] of operands) {
		if (operand !== null) continue
		const at = operator === '' ? path : `${path}.${operator}`
		throw new InvalidQuery(at, `${at} must be an integer.`)
	}
	const compare = fieldCondition(model, field.name, value, path, integerOperand)
	return { [field.name]: { ...compare, ...tally(models, model, field, scope) } }
}

/**
 * Stops startup on a count whose `distinct` names no field of its target a
 * group takes, repeats one, or names one with a read rule (D-438).
 */
export function checkCounts(models: Models): void {
	for (const model of models.values()) {
		for (const field of model.fields.values()) {
			if (!isCount(field)) continue
			const at = `${model.name}.${field.name}.distinct`
			const names = field.options['distinct']
			if (names === undefined) continue
			if (!Array.isArray(names) || names.length === 0) {
				throw new Refused(`${at} must be a non-empty list of fields.`)
			}
			const target = modelOf(models, field.target)
			for (const [index, name] of names.entries()) {
				checkKey(target, name, `${at}.${index}`, names.indexOf(name) < index)
			}
		}
	}
}

function checkKey(
	target: ModelInfo,
	name: unknown,
	at: string,
	repeated: boolean,
): void {
	if (typeof name !== 'string') throw new Refused(`${at} must be a field.`)
	if (repeated) throw new Refused(`${at} repeats ${name}.`)
	const known = target.fields.get(name)
	if (known?.kind !== 'one' || !known.stored || known.of !== undefined) {
		try {
			typeOf(target, name, at, 'counted')
		} catch (error) {
			if (error instanceof InvalidQuery) throw new Refused(error.message)
			throw error
		}
	}
	if (fieldRule(target, name, 'read') !== undefined) {
		throw new Refused(
			`${at}: ${target.name}.${name} has a read rule, so the count cannot tell its values apart.`,
		)
	}
}
