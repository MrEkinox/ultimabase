// A read's arguments: `select`, `include`, `orderBy`, `take`, `skip` and
// `cursor` checked (D-20), as the adapter's read and the shape of the result.
import type { Filter, Nested } from './adapter.ts'
import { and } from './access.ts'
import { InvalidQuery } from './errors.ts'
import { oneOfArgs } from './one-of-read.ts'
import { partialOf, plain, targetNames } from './partial-target.ts'
import { concealed } from './one-sided.ts'
import type { ModelInfo } from './schema.ts'
import type { VirtualInfo } from './schema-virtuals.ts'
import { countRead, isCount, tally } from './count-view.ts'
import type { Tally } from './count-view.ts'
import { counted } from './query-counted.ts'
import { omitted } from './query-omit.ts'
import { orderBy } from './query-order.ts'
import type { Models, Scope } from './query-where.ts'
import {
	entries,
	isObject,
	modelOf,
	normalizeWhere,
	systemFields,
	unknownKey,
} from './query-where.ts'
import { valued } from './relations.ts'

/** What a query returns of each row, and of each relation it reads. */
export type Shape = {
	readonly model: ModelInfo
	readonly fields: readonly string[]
	readonly relations: ReadonlyMap<string, Shape>
	/** The `many` relations `_count` returns (D-134), and the counts (D-438). */
	readonly counts: readonly string[]
	readonly virtuals: ReadonlyMap<string, VirtualRead>
	/** Each `oneOf` it reads, and the kinds it shows (D-247). */
	readonly oneOfs: ReadonlyMap<string, ReadonlySet<string>>
	/** The names it reads that a field read rule may hide (D-44). */
	readonly ruled: readonly string[]
	/**
	 * The included `one` relations whose stored key a rule or a virtual reads,
	 * a `oneOf`'s together: their row may read `null` all the same (D-184).
	 */
	readonly keys: readonly (readonly string[])[]
}

/** A virtual a read computes (D-151): its input, and a model's rows. */
export type VirtualRead = {
	readonly info: VirtualInfo
	readonly input: { readonly [key: string]: unknown }
	readonly path: string
	readonly plan: Plan | undefined
}

export type Plan = { readonly read: Nested; readonly shape: Shape }

/** Without `select`, scalar fields return and relations do not (D-20). */
function scalars(model: ModelInfo): string[] {
	return [
		...systemFields,
		...[...model.fields.values()]
			.filter((field) => field.kind === 'scalar')
			.map((field) => field.name),
	]
}

export function integer(value: unknown, path: string, least?: number): number {
	if (
		typeof value !== 'number' ||
		!Number.isSafeInteger(value) ||
		(least !== undefined && value < least)
	) {
		const range = least === undefined ? '' : ` of at least ${least}`
		throw new InvalidQuery(path, `${path} must be an integer${range}.`)
	}
	return value
}

/**
 * A unique target (D-52): exactly `id`, a unique field or a unique index;
 * with `filtered`, other filters next to it (D-437).
 */
export function uniqueWhere(
	models: Models,
	model: ModelInfo,
	where: unknown,
	path: string,
	scope?: Scope,
	filtered = false,
): Filter {
	const given = entries(where, path)
	const names = targetNames(model, where, filtered)
	if (names === undefined) {
		const which = 'id, a unique field or a unique index of'
		throw new InvalidQuery(
			path,
			filtered
				? `${path} must name ${which} ${model.name}, each with a value.`
				: `${path} must name exactly ${which} ${model.name}.`,
		)
	}
	const filter: { [field: string]: unknown } = {}
	const fixed = partialOf(model, where, filtered)?.where
	for (const [key, value] of given) {
		const at = `${path}.${key}`
		if (!names.includes(key) || fixed?.has(key)) filter[key] = value
		else if (!plain(value)) throw new InvalidQuery(at, `${at} must be a value.`)
		else {
			const field = model.fields.get(key)
			filter[key] = field?.kind === 'one' ? { is: { id: value } } : value
		}
	}
	return normalizeWhere(models, model, filter, path, scope)
}

/** A read narrowed to the rows of a read filter, its cursor too (D-86). */
export function restrict(read: Nested, readable: Filter | undefined): Nested {
	if (readable === undefined) return read
	return {
		...read,
		where: and(read.where, readable),
		...(read.cursor === undefined
			? {}
			: { cursor: and(read.cursor, readable) }),
	}
}

type Kind = 'many' | 'one'

/** A virtual's `true` or its input, with a model's `select`, `include`, `omit`. */
function virtualRead(
	models: Models,
	info: VirtualInfo,
	value: unknown,
	path: string,
	scope: Scope | undefined,
): VirtualRead {
	const { output } = info
	const target = output.kind === 'model' ? output.name : undefined
	const shaping: { [key: string]: unknown } = {}
	const input: { [key: string]: unknown } = {}
	for (const [key, given] of value === true ? [] : entries(value, path)) {
		if (target !== undefined && oneKeys.has(key)) shaping[key] = given
		else if (info.input === undefined) {
			throw unknownKey(`${path}.${key}`, info.model)
		} else input[key] = given
	}
	const nested =
		target === undefined
			? undefined
			: plan(
					models,
					modelOf(models, target),
					shaping,
					path,
					'one',
					oneKeys,
					scope,
				)
	return { info, input, path, plan: nested }
}

/** The `keys` of a shape: a rule may read any of them, a virtual its needs. */
function keysOf(
	model: ModelInfo,
	relations: ReadonlyMap<string, Shape>,
	oneOfs: ReadonlyMap<string, unknown>,
	read: 'all' | readonly string[],
): string[][] {
	const keys: string[][] = []
	for (const name of relations.keys()) {
		const field = model.fields.get(name)
		if (field?.kind !== 'one' || !field.stored || field.of !== undefined)
			continue
		if (read === 'all' || read.includes(name)) keys.push([name])
	}
	for (const name of read === 'all' ? oneOfs.keys() : []) {
		const kinds = model.oneOfs.get(name)?.kinds.values() ?? []
		keys.push([...kinds].map(({ field }) => field))
	}
	return keys
}

/**
 * The arguments of a relation read, or of a top-level read when `path` is
 * empty. A `scope` checks them and narrows each included relation (D-86).
 */
export function plan(
	models: Models,
	model: ModelInfo,
	args: unknown,
	path: string,
	kind: Kind,
	keys: ReadonlySet<string>,
	scope?: Scope,
): Plan {
	const given = new Map(args === undefined ? [] : entries(args, path || 'args'))
	const at = (key: string): string => (path === '' ? key : `${path}.${key}`)
	for (const key of given.keys()) {
		if (!keys.has(key)) throw unknownKey(at(key), model.name)
	}
	const select = given.get('select')
	const include = given.get('include')
	if (select !== undefined && include !== undefined) {
		throw new InvalidQuery(
			path,
			`${at('select')} and include cannot be used together.`,
		)
	}
	if (select !== undefined && given.has('omit')) {
		throw new InvalidQuery(
			path,
			`${at('select')} and omit cannot be used together.`,
		)
	}
	const read: {
		-readonly [K in keyof Nested]: Nested[K]
	} = {}
	const fields: string[] = select === undefined ? scalars(model) : []
	const relations = new Map<string, Shape>()
	const virtuals = new Map<string, VirtualRead>()
	for (const info of select === undefined ? model.virtuals.values() : []) {
		if (info.default)
			virtuals.set(info.name, virtualRead(models, info, true, '', scope))
	}
	const nested: { [field: string]: Nested } = {}
	const oneOfs = new Map<string, ReadonlySet<string>>()
	const related = (
		name: string,
		value: unknown,
		where: string,
		shown = true,
	): void => {
		const field = model.fields.get(name)
		if (field === undefined || field.kind === 'scalar') return
		const relation = plan(
			models,
			modelOf(models, field.target),
			value,
			where,
			field.kind,
			field.kind === 'many' ? manyKeys : oneKeys,
			scope,
		)
		nested[name] = restrict(relation.read, scope?.related(model, field))
		if (shown) relations.set(name, relation.shape)
	}
	let count = new Map<string, Filter>()
	const tallies = new Map<string, Tally>()
	const chosen = select ?? include
	if (chosen !== undefined) {
		const base = select === undefined ? 'include' : 'select'
		for (const [name, value] of entries(chosen, at(base))) {
			const where = `${at(base)}.${name}`
			if (name === '_count') {
				if (value === false) continue
				count = counted(models, model, value, where, scope)
				continue
			}
			const virtual = model.virtuals.get(name)
			if (virtual !== undefined) {
				if (value === false) virtuals.delete(name)
				else
					virtuals.set(name, virtualRead(models, virtual, value, where, scope))
				continue
			}
			const oneOf = model.oneOfs.get(name)
			if (oneOf !== undefined) {
				if (value === false) continue
				oneOfs.set(name, oneOfArgs(model.name, oneOf, value, where, related))
				continue
			}
			const field = model.fields.get(name)
			const scalar =
				field === undefined
					? systemFields.includes(name)
					: field.kind === 'scalar'
			if (
				(field === undefined && !scalar) ||
				concealed(field) ||
				(base === 'include' && scalar)
			) {
				throw unknownKey(where, model.name)
			}
			if (value === false) continue
			// An exists reads one row's id, whether one is there (D-246).
			const exists = field?.kind === 'many' && field.exists === true
			if (scalar || exists || isCount(field)) {
				if (value !== true) {
					throw new InvalidQuery(where, `${where} must be a boolean.`)
				}
			}
			if (scalar) {
				fields.push(name)
				continue
			}
			// A count is read with `_count`, as a number (D-438).
			if (isCount(field)) {
				tallies.set(name, tally(models, model, field, scope))
				continue
			}
			related(name, exists ? oneId : value === true ? undefined : value, where)
		}
	}
	const hidden = omitted(model, given.get('omit'), at('omit'))
	const shown = fields.filter((name) => !hidden.has(name))
	for (const name of hidden) virtuals.delete(name)
	const needs = [...virtuals.values()].flatMap(({ info }) => info.needs)
	const counts = [...count.keys(), ...tallies.keys()]
	// A needed view is read as the caller, out of the row unless asked (D-456).
	for (const name of new Set(needs)) {
		const field = model.fields.get(name)
		if (!valued(field)) continue
		if (isCount(field)) tallies.set(name, tally(models, model, field, scope))
		else related(name, oneId, at(name), false)
	}
	if (Object.keys(nested).length > 0) read.include = nested
	Object.assign(read, countRead(count, tallies))
	if (given.has('where')) {
		read.where = normalizeWhere(
			models,
			model,
			given.get('where'),
			at('where'),
			scope,
		)
	}
	if (kind === 'many') {
		// `_relevance` ranks by the `_search` at the top of `where` (D-148).
		const search: unknown = read.where?.['_search']
		read.orderBy = orderBy(
			models,
			model,
			given.get('orderBy') ?? [],
			at('orderBy'),
			scope,
			isObject(search) && typeof search['search'] === 'string'
				? search['search']
				: undefined,
		)
		if (given.has('take')) read.take = integer(given.get('take'), at('take'))
		if (given.has('skip')) read.skip = integer(given.get('skip'), at('skip'), 0)
		if (given.has('cursor')) {
			read.cursor = uniqueWhere(
				models,
				model,
				given.get('cursor'),
				at('cursor'),
				scope,
			)
		}
	}
	// A field read rule may read any field of the row (D-136).
	const names = [
		...shown,
		...relations.keys(),
		...oneOfs.keys(),
		...counts,
		...virtuals.keys(),
		...needs,
	]
	const ruled = [...new Set(names)].filter((name) => scope?.ruled(model, name))
	if (ruled.length === 0) {
		const stored = needs.filter((name) => !valued(model.fields.get(name)))
		read.fields = [...new Set(['id', ...shown, ...stored])]
	}
	return {
		read,
		shape: {
			model,
			fields: shown,
			relations,
			counts,
			virtuals,
			oneOfs,
			ruled,
			keys: keysOf(model, relations, oneOfs, ruled.length > 0 ? 'all' : needs),
		},
	}
}

/** What an exists reads: one row's id, whether one is there (D-246). */
const oneId = { take: 1, select: { id: true } } as const

/** The keys that shape a read's rows. */
export const oneKeys: ReadonlySet<string> = new Set([
	'select',
	'include',
	'omit',
])
const manyKeys = new Set([
	...oneKeys,
	'where',
	'orderBy',
	'take',
	'skip',
	'cursor',
])
