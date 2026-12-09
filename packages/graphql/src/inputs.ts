// The read inputs (D-107), as the query API spells them (D-20): filters,
// `where`, `orderBy` and the `@oneOf` unique target.
import { valued } from 'ultimabase/internal'
import { readable, readableOneOfs } from '@ultimabase/http/internal'
import type { GraphQLInputFieldConfigMap, GraphQLNamedInputType } from 'graphql'
import {
	GraphQLBoolean,
	GraphQLEnumType,
	GraphQLID,
	GraphQLInputObjectType,
	GraphQLNonNull,
	GraphQLString,
} from 'graphql'
import type { SchemaField } from 'ultimabase'
import { upper } from './names.ts'
import { oneOfFilter } from './one-ofs.ts'
import {
	list,
	presenceFilter,
	scalarFilter,
	systemFilter,
	viewFilter,
} from './filters.ts'
import type { Args, Registry, Scalar } from './registry.ts'
import { deprecated, scalarType } from './registry.ts'

/** An input object's value, as the kernel's arguments. */
export const objectOf = (value: unknown): Args =>
	typeof value === 'object' && value !== null ? { ...value } : {}

/** Whether a model has fields its `_search` matches (D-148). */
const searched = (fields: readonly SchemaField[]): boolean =>
	fields.some((field) => field.kind === 'scalar' && field.search === true)

export const relationFilter = (
	registry: Registry,
	field: Exclude<SchemaField, Scalar>,
): GraphQLInputObjectType => {
	const one = field.kind === 'one'
	const name = `${field.target}${one ? 'Relation' : 'ListRelation'}Filter`
	return registry.input(
		name,
		() =>
			new GraphQLInputObjectType({
				name,
				fields: () => {
					const type = whereInput(registry, field.target)
					const fields: GraphQLInputFieldConfigMap = Object.fromEntries(
						(one ? ['is', 'isNot'] : ['some', 'every', 'none']).map((key) => [
							key,
							{ type },
						]),
					)
					// The caller's user, read by the kernel (D-189).
					if (registry.entry(field.target).exposed.user) {
						fields['viewer'] = { type: GraphQLBoolean }
					}
					return fields
				},
			}),
	)
}

/** `PostWhereInput`. */
export function whereInput(
	registry: Registry,
	model: string,
): GraphQLInputObjectType {
	const name = `${model}WhereInput`
	return registry.input(
		name,
		() =>
			new GraphQLInputObjectType({
				name,
				fields: () => {
					const self = whereInput(registry, model)
					const fields: GraphQLInputFieldConfigMap = {
						AND: { type: list(self) },
						OR: { type: list(self) },
						NOT: { type: list(self) },
						id: { type: systemFilter(registry, 'id') },
						createdAt: { type: systemFilter(registry, 'createdAt') },
						updatedAt: { type: systemFilter(registry, 'updatedAt') },
					}
					const entry = registry.entry(model)
					if (searched(readable(entry))) {
						fields['_search'] = { type: GraphQLString }
					}
					for (const field of readable(entry)) {
						const fieldType = entry.exposed.fieldTypes[field.name]
						// A plugin field on its presence alone, but a list (D-404).
						if (fieldType !== undefined) {
							const listed = field.kind === 'scalar' && field.list
							if (!listed && fieldType.options['list'] !== true) {
								fields[field.name] = { type: presenceFilter(registry) }
							}
							continue
						}
						fields[field.name] = {
							type:
								field.kind === 'scalar'
									? scalarFilter(registry, model, field)
									: field.kind === 'many' && valued(field)
										? viewFilter(registry, field)
										: relationFilter(registry, field),
						}
					}
					// A `oneOf` by its kind, a kind, or the fields they share (D-247).
					for (const oneOf of readableOneOfs(entry)) {
						fields[oneOf.name] = {
							type: oneOfFilter(
								registry,
								model,
								oneOf,
								(target) => whereInput(registry, target),
								(field) => relationFilter(registry, field),
							),
						}
					}
					return deprecated(entry, fields)
				},
			}),
	)
}

const sortOrder = (registry: Registry): GraphQLEnumType =>
	registry.enum(
		'SortOrder',
		() =>
			new GraphQLEnumType({
				name: 'SortOrder',
				values: { asc: { value: 'asc' }, desc: { value: 'desc' } },
			}),
	)

/** `CountOrderByInput`: a `many` relation sorted by its rows (D-134). */
const countOrderBy = (registry: Registry): GraphQLInputObjectType =>
	registry.input(
		'CountOrderByInput',
		() =>
			new GraphQLInputObjectType({
				name: 'CountOrderByInput',
				fields: { _count: { type: sortOrder(registry) } },
			}),
	)

/**
 * `PostOrderByInput`: scalar fields but json, lists and plugin fields, as
 * the kernel sorts (D-94, D-120, D-122); a `one` relation as its target's,
 * a `many` one by its count (D-134), a view read as a value as one (D-440).
 */
export function orderByInput(
	registry: Registry,
	model: string,
): GraphQLInputObjectType {
	const name = `${model}OrderByInput`
	return registry.input(
		name,
		() =>
			new GraphQLInputObjectType({
				name,
				fields: () => {
					const type = sortOrder(registry)
					const fields: GraphQLInputFieldConfigMap = {
						id: { type },
						createdAt: { type },
						updatedAt: { type },
					}
					const entry = registry.entry(model)
					// The kernel refuses it in a relation's: a read ranks by its own search.
					if (searched(readable(entry))) fields['_relevance'] = { type }
					for (const field of readable(entry)) {
						if (field.kind === 'one') {
							// A `one` view sorts nothing (D-240).
							if (field.stored || field.from === undefined) {
								fields[field.name] = {
									type: orderByInput(registry, field.target),
								}
							}
						} else if (field.kind === 'many') {
							// A view read as a value sorts as one (D-438, D-440).
							fields[field.name] = {
								type: valued(field) ? type : countOrderBy(registry),
							}
						} else if (
							field.type !== 'json' &&
							!field.list &&
							entry.exposed.fieldTypes[field.name] === undefined
						) {
							fields[field.name] = { type }
						}
					}
					return deprecated(entry, fields)
				},
			}),
	)
}

/** A unique field's type: a `one` relation's is its target's `ID`. */
function uniqueType(
	registry: Registry,
	model: string,
	name: string,
): GraphQLNamedInputType {
	const field = registry.entry(model).model.fields.find((f) => f.name === name)
	return field?.kind === 'scalar'
		? scalarType(registry, model, field)
		: GraphQLID
}

const compositeName = (fields: readonly string[]): string => fields.join('_')

/**
 * `PostWhereUniqueInput @oneOf`: `id`, each unique field, and each unique
 * index as `author_slug: { author, slug }`.
 */
export function uniqueInput(
	registry: Registry,
	model: string,
): GraphQLInputObjectType {
	const name = `${model}WhereUniqueInput`
	return registry.input(name, () => {
		const fields: GraphQLInputFieldConfigMap = {}
		const { exposed } = registry.entry(model)
		// A field only Master reads is absent, as from the filters (D-44).
		const uniques = exposed.uniques.filter((unique) =>
			unique.every((field) => exposed.readRules[field] !== 'private'),
		)
		for (const unique of uniques) {
			const [only] = unique
			if (unique.length === 1 && only !== undefined) {
				fields[only] = { type: uniqueType(registry, model, only) }
				continue
			}
			const key = compositeName(unique)
			const composite = `${model}${unique.map(upper).join('')}UniqueInput`
			fields[key] = {
				type: new GraphQLInputObjectType({
					name: composite,
					fields: Object.fromEntries(
						unique.map((field) => [
							field,
							{ type: new GraphQLNonNull(uniqueType(registry, model, field)) },
						]),
					),
				}),
			}
		}
		return new GraphQLInputObjectType({ name, fields, isOneOf: true })
	})
}

/** A `@oneOf` unique target as the kernel's flat `where`. */
export function uniqueWhere(
	registry: Registry,
	model: string,
	where: Args,
): Args {
	const composites = new Set(
		registry
			.entry(model)
			.exposed.uniques.filter((unique) => unique.length > 1)
			.map(compositeName),
	)
	const flat: { [field: string]: unknown } = {}
	for (const [key, value] of Object.entries(where)) {
		if (composites.has(key) && typeof value === 'object') {
			Object.assign(flat, value)
		} else flat[key] = value
	}
	return flat
}
