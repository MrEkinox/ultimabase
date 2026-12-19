// A partial unique index as a unique target: its fields, and next to them
// its filter's fields with the filter's values (D-454).
import { normalized } from './decimal.ts'
import { InvalidQuery } from './errors.ts'
import { isObject } from './query-values.ts'
import type { ModelInfo } from './schema.ts'

type Fixed = {
	readonly fields: readonly string[]
	/** Its filter's fields, each with the value its rows hold. */
	readonly where: ReadonlyMap<string, unknown>
	/** Its fields and its filter's, which a target names. */
	readonly names: readonly string[]
}

type Given = { readonly [name: string]: unknown }

const known = new WeakMap<ModelInfo, readonly Fixed[]>()

/** The partial unique indexes of `model` whose filter holds no `not`. */
function partials(model: ModelInfo): readonly Fixed[] {
	const cached = known.get(model)
	if (cached !== undefined) return cached
	const found = model.definition.indexes.flatMap((index): Fixed[] => {
		if (index.unique !== true || !isObject(index.where)) return []
		const where = new Map<string, unknown>()
		for (const [name, given] of Object.entries(index.where)) {
			if (isObject(given) && !('equals' in given)) return []
			where.set(name, isObject(given) ? given['equals'] : given)
		}
		const names = [...new Set([...index.fields, ...where.keys()])]
		return [{ fields: index.fields, where, names }]
	})
	known.set(model, found)
	return found
}

/**
 * A unique field's value as text, the same given as stored. A row read holds
 * the values its item gave.
 */
export function valueText(
	model: ModelInfo,
	name: string,
	value: unknown,
): string {
	// A stored `one` key comes as `{ id }`, a given one as its id.
	const key = isObject(value) ? value['id'] : value
	if (key instanceof Date) return String(key.getTime())
	const field = model.fields.get(name)
	if (
		typeof key === 'string' &&
		field?.kind === 'scalar' &&
		field.type === 'decimal'
	) {
		return normalized(key, field.scale ?? 0)
	}
	return JSON.stringify(key)
}

/** A value a unique target names: no `null`, no object (D-52). */
export const plain = (value: unknown): boolean =>
	value !== null && !isObject(value)

/**
 * The partial index `where` targets: a value for each of its fields, and
 * its filter's value for each field of its filter; exactly those unless
 * `filtered` (D-437).
 */
export function partialOf(
	model: ModelInfo,
	where: unknown,
	filtered: boolean,
): Fixed | undefined {
	const given: Given = isObject(where) ? where : {}
	const size = Object.values(given).filter((value) => value !== undefined)
	return partials(model).find(
		(partial) =>
			partial.fields.every(
				(field) =>
					given[field] !== undefined && (!filtered || plain(given[field])),
			) &&
			[...partial.where].every(
				([name, value]) =>
					valueText(model, name, given[name]) === valueText(model, name, value),
			) &&
			(filtered || size.length === partial.names.length),
	)
}

/**
 * The fields of the unique target `where` names: exactly them, or with
 * `filtered` the first unique set whose values are all plain, `id` first,
 * next to other filters (D-437).
 */
export function targetNames(
	model: ModelInfo,
	where: unknown,
	filtered = false,
): readonly string[] | undefined {
	const named = new Set(
		Object.entries(isObject(where) ? where : {})
			.filter(([, value]) => value !== undefined && (!filtered || plain(value)))
			.map(([key]) => key),
	)
	return (
		model.uniques.find(
			(fields) =>
				fields.every((field) => named.has(field)) &&
				(filtered || fields.length === named.size),
		) ?? partialOf(model, where, filtered)?.names
	)
}

/**
 * The `create` of an `upsert` or a `connectOrCreate` whose `where` targets a
 * partial index, with its filter's values: another value is refused.
 */
export function filled<D>(
	model: ModelInfo,
	where: unknown,
	create: D,
	path: string,
): D | { [name: string]: unknown } {
	const partial = partialOf(model, where, false)
	if (partial === undefined || !isObject(create)) return create
	const data: { [name: string]: unknown } = { ...create }
	for (const [name, value] of partial.where) {
		const at = `${path}.${name}`
		if (data[name] === undefined) data[name] = value
		else if (
			valueText(model, name, data[name]) !== valueText(model, name, value)
		) {
			throw new InvalidQuery(
				at,
				`${at} must be ${JSON.stringify(value)}, as the where's index holds.`,
			)
		}
	}
	return data
}
