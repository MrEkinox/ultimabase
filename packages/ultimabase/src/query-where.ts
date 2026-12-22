// A caller's `where`, checked and normalized for the adapter (D-20, D-73):
// shorthands become `{ equals }`, `undefined` goes (D-84), and an unknown
// key fails with its path.
import type { Condition, Filter, ScalarType } from './adapter.ts'
import { storedValue } from './decimal.ts'
import { InvalidQuery } from './errors.ts'
import type { FieldInfo, ModelInfo } from './schema.ts'
import { oneOfFilters } from './one-of-where.ts'
import { concealed } from './one-sided.ts'
import { listCondition } from './query-conditions.ts'
import { checkPresence } from './query-presence.ts'
import { isPathFilter, jsonCondition } from './query-json.ts'
import { searchedFields } from './query-search.ts'
import { viewWhere } from './count-view.ts'
import {
	clean,
	cleanText,
	deepJson,
	entries,
	isObject,
	jsonFit,
	misfit,
	storedDate,
	unknownKey,
} from './query-values.ts'

export type { Scalar, ScalarCheck } from './query-values.ts'
export {
	clean,
	entries,
	integerRange,
	isInteger,
	isJson,
	isObject,
	misfit,
	storedDate,
	unknownKey,
} from './query-values.ts'

export type Models = ReadonlyMap<string, ModelInfo>

/** The model, or the table, of `name`; another name is a kernel bug. */
export function modelOf<T>(models: ReadonlyMap<string, T>, name: string): T {
	const model = models.get(name)
	if (model === undefined) throw new Error(`Unknown model ${name}.`)
	return model
}

export const byId = (id: string): Filter => ({ id: { equals: id } })
export const byIds = (ids: readonly string[]): Filter => ({ id: { in: ids } })

/** What a query does with a field: a read rule refuses each (D-44, D-143, D-147). */
export type Verb = 'filters' | 'sorts' | 'aggregates' | 'compares'

/** What a caller other than Master may filter on and see (D-86). */
export type Scope = {
	/** Fails on a field with a read rule (D-44). */
	readonly check: (
		model: ModelInfo,
		field: string,
		path: string,
		verb: Verb,
	) => void
	/** Whether the caller runs a field read rule on it (D-44). */
	readonly ruled: (model: ModelInfo, field: string) => boolean
	/** A model's read filter; `undefined` when every row passes. */
	readonly readable: (model: string) => Filter | undefined
	/**
	 * The rows a relation reads: its filter (D-151, D-240) and its target's
	 * read filter; `undefined` when every row passes.
	 */
	readonly related: (
		model: ModelInfo,
		field: Extract<FieldInfo, { readonly kind: 'one' | 'many' }>,
	) => Filter | undefined
	/** The caller's user id, which `viewer` reads (D-189). */
	readonly viewer: string | undefined
}

/** `id`, `createdAt` and `updatedAt`, which every model has (D-22). */
const system: ReadonlyMap<string, ScalarType | 'id'> = new Map([
	['id', 'id'],
	['createdAt', 'dateTime'],
	['updatedAt', 'dateTime'],
])
export const systemFields: readonly string[] = [...system.keys()]

type Single = ScalarType | 'id'

function typeOf(model: ModelInfo, name: string): ScalarType | 'id' | undefined {
	const field = model.fields.get(name)
	return field?.kind === 'scalar' ? field.type : system.get(name)
}

/** Whether `value` fits a field, or a system field, which has no info (D-22). */
const fits = (type: Single, value: unknown, field: FieldInfo | undefined) =>
	field?.kind === 'scalar'
		? misfit(value, field) === undefined
		: type === 'dateTime'
			? storedDate(value)
			: typeof value === 'string' && clean(value)

const base = new Set(['equals', 'not', 'in', 'notIn'])
const ordered = new Set(['lt', 'lte', 'gt', 'gte'])
const text = new Set(['contains', 'startsWith', 'endsWith'])

const sorted = new Set([...base, ...ordered])
const texts = new Set([...base, ...text])

/** The operators of each type; the others take `base` alone. */
const operators: ReadonlyMap<Single, ReadonlySet<string>> = new Map([
	['number', sorted],
	['decimal', sorted],
	['dateTime', sorted],
	['date', sorted],
	['string', new Set([...texts, 'mode'])],
	['id', texts],
	['enum', texts],
])

/**
 * The operands of a value other than the field's, as an aggregate's in a
 * `having` (D-149): their type, and their check, which stores each.
 */
export type Operand = {
	readonly type: ScalarType
	readonly check: (item: unknown, at: string) => unknown
}

function scalarCondition(
	model: ModelInfo,
	name: string,
	type: Single,
	value: unknown,
	path: string,
	other?: Operand['check'],
	owner = model.name,
): Condition | undefined {
	const field = model.fields.get(name)
	const fit = (item: unknown, at: string): unknown => {
		if (!fits(type, item, field)) {
			if (type === 'json' && jsonFit(item) === 'deep') throw deepJson(at)
			throw new InvalidQuery(at, `${at} does not fit ${model.name}.${name}.`)
		}
		return field?.kind === 'scalar' ? storedValue(item, field) : item
	}
	const check = (item: unknown, at: string, nullable: boolean): unknown =>
		item === null && nullable ? null : (other ?? fit)(item, at)
	// A primitive, a `Date` or a list is `equals`; an object is a filter, on
	// `json` too, which compares whole values with `equals` as in Prisma.
	if (value === null || !isObject(value)) {
		return { equals: check(value, path, true) }
	}
	const allowed = operators.get(type) ?? base
	const condition: { [operator: string]: unknown } = {}
	let insensitive = false
	for (const [operator, operand] of entries(value, path)) {
		const at = `${path}.${operator}`
		if (!allowed.has(operator)) throw unknownKey(at, owner)
		if (operator === 'in' || operator === 'notIn') {
			if (!Array.isArray(operand)) {
				throw new InvalidQuery(at, `${at} must be a list.`)
			}
			condition[operator] = operand.map((item: unknown, index) =>
				check(item, `${at}.${index}`, false),
			)
		} else if (operator === 'mode') {
			if (operand !== 'insensitive') {
				throw new InvalidQuery(at, `${at} must be 'insensitive'.`)
			}
			insensitive = true
		} else if (text.has(operator)) {
			condition[operator] = cleanText(operand, at)
		} else {
			condition[operator] = check(operand, at, base.has(operator))
		}
	}
	// `mode` alone filters nothing, as in Prisma (D-140).
	if (Object.keys(condition).length === 0) return undefined
	return insensitive ? { ...condition, mode: 'insensitive' } : condition
}

/** A field's condition, or `operand`'s; an unknown key is on `owner`. */
export function fieldCondition(
	model: ModelInfo,
	name: string,
	value: unknown,
	path: string,
	operand?: Operand,
	owner: string = model.name,
): Condition | undefined {
	const type = operand?.type ?? typeOf(model, name)
	if (type === undefined) throw unknownKey(path, owner)
	return scalarCondition(model, name, type, value, path, operand?.check, owner)
}

/**
 * A relation operator that sees readable targets only (D-86): an unreadable
 * row is absent, so `is: null` holds when the target is unreadable.
 */
export function restricted(
	operator: string,
	inner: Filter | null,
	readable: Filter,
): Condition {
	if (inner === null) {
		return operator === 'is' ? { isNot: readable } : { is: readable }
	}
	if (operator === 'every') {
		return { every: { OR: [{ NOT: [readable] }, inner] } }
	}
	return { [operator]: { AND: [readable, inner] } }
}

/**
 * `viewer` as the operator and filter it stands for (D-189): the caller's
 * user, or no row when the caller is no user.
 */
function viewerOperand(
	model: ModelInfo,
	field: Extract<FieldInfo, { readonly kind: 'one' | 'many' }>,
	target: ModelInfo,
	operand: unknown,
	at: string,
	viewer: string | undefined,
): [string, unknown] {
	if (!target.users) {
		throw new InvalidQuery(
			at,
			`${at}: ${model.name}.${field.name} is no relation to the user model.`,
		)
	}
	if (typeof operand !== 'boolean') {
		throw new InvalidQuery(at, `${at} must be a boolean.`)
	}
	const one = field.kind === 'one'
	const operator = operand ? (one ? 'is' : 'some') : one ? 'isNot' : 'none'
	return [
		operator,
		viewer === undefined ? { OR: [] } : { id: { equals: viewer } },
	]
}

function relationFilters(
	models: Models,
	model: ModelInfo,
	field: Extract<FieldInfo, { readonly kind: 'one' | 'many' }>,
	value: unknown,
	path: string,
	scope: Scope | undefined,
	depth: number,
): Filter[] {
	const target = modelOf(models, field.target)
	const view = viewWhere(models, model, field, value, path, scope)
	if (view !== undefined) return [view]
	const readable = scope?.related(model, field)
	const allowed =
		field.kind === 'one' ? ['is', 'isNot'] : ['some', 'every', 'none']
	const filters: Filter[] = []
	for (const [key, given] of entries(value, path)) {
		const at = `${path}.${key}`
		const [operator, operand] =
			key === 'viewer'
				? viewerOperand(model, field, target, given, at, scope?.viewer)
				: [key, given]
		if (!allowed.includes(operator)) throw unknownKey(at, model.name)
		const inner =
			operand === null && field.kind === 'one'
				? null
				: normalizeWhere(models, target, operand, at, scope, false, depth + 1)
		filters.push({
			[field.name]:
				readable === undefined
					? { [operator]: inner }
					: restricted(operator, inner, readable),
		})
	}
	return filters
}

function list(
	models: Models,
	model: ModelInfo,
	value: unknown,
	path: string,
	single: boolean,
	scope: Scope | undefined,
	stored: boolean,
	depth: number,
): Filter[] {
	const at = (item: unknown, to: string) =>
		normalizeWhere(models, model, item, to, scope, stored, depth + 1)
	if (Array.isArray(value)) {
		return value.map((item: unknown, index) => at(item, `${path}.${index}`))
	}
	if (single) return [at(value, path)]
	throw new InvalidQuery(path, `${path} must be a list.`)
}

/** The most levels a filter nests, well within the stack (D-228). */
export const maxFilterDepth = 32

/** Refuses a filter `depth` levels deep, past `maxFilterDepth` (D-228). */
export function checkDepth(depth: number, path: string): void {
	if (depth <= maxFilterDepth) return
	throw new InvalidQuery(
		path,
		`${path}: the filter is nested more than ${maxFilterDepth} levels deep.`,
	)
}

/**
 * A `where` of `model`, normalized; `path` names it in errors. With a
 * `scope`, relation filters see readable rows only (D-86). A plugin field
 * is filtered on its presence alone (D-404), save in a `beforeFind`'s,
 * `stored`, in its stored form (D-122). Each `AND`, `OR`, `NOT` and
 * relation filter is a level deeper.
 */
export function normalizeWhere(
	models: Models,
	model: ModelInfo,
	where: unknown,
	path: string,
	scope?: Scope,
	stored = false,
	depth = 1,
): Filter {
	checkDepth(depth, path)
	const filter: { [key: string]: Condition | Filter[] } = {}
	const relations: Filter[] = []
	for (const [key, value] of entries(where, path)) {
		const at = `${path}.${key}`
		if (key === 'AND' || key === 'NOT' || key === 'OR') {
			const single = key !== 'OR'
			filter[key] = list(models, model, value, at, single, scope, stored, depth)
			continue
		}
		if (key === '_search' && searchedFields(model.fields.values()).length > 0) {
			if (value !== undefined) filter[key] = { search: cleanText(value, at) }
			continue
		}
		const oneOf = model.oneOfs.get(key)
		if (oneOf !== undefined) {
			scope?.check(model, key, at, 'filters')
			const related = (name: string, operand: unknown, to: string) => {
				const one = model.fields.get(name)
				if (one?.kind !== 'one') throw new Error('A kind has its one.')
				return relationFilters(models, model, one, operand, to, scope, depth)
			}
			relations.push(...oneOfFilters(model.name, oneOf, value, at, related))
			continue
		}
		const field = model.fields.get(key)
		const type = typeOf(model, key)
		if ((field === undefined && type === undefined) || concealed(field)) {
			throw unknownKey(at, model.name)
		}
		if (field?.kind === 'scalar' && field.codec !== undefined && !stored) {
			checkPresence(`${model.name}.${key}`, field.codec, field.list, value, at)
		}
		scope?.check(model, key, at, 'filters')
		if (field !== undefined && field.kind !== 'scalar') {
			relations.push(
				...relationFilters(models, model, field, value, at, scope, depth),
			)
			continue
		}
		const condition =
			type === undefined
				? undefined
				: field?.kind === 'scalar' && field.list
					? listCondition(model, field, value, at)
					: type === 'json' && isPathFilter(value)
						? jsonCondition(model.name, value, at)
						: scalarCondition(model, key, type, value, at)
		if (condition !== undefined) filter[key] = condition
	}
	const [only, ...others] = relations
	if (only === undefined) return filter
	// One relation filter stays in place; more join `AND`, and so does one
	// whose key the `where` holds: the `OR` of a `oneOf`'s `is` (D-247).
	const apart = Object.keys(only).every((key) => filter[key] === undefined)
	if (others.length === 0 && apart && filter['AND'] === undefined) {
		return { ...filter, ...only }
	}
	const and = filter['AND']
	return {
		...filter,
		AND: [...(Array.isArray(and) ? and : []), ...relations],
	}
}
