// The filters of a field's values, as the kernel's operators (D-20, D-107),
// a view's by the value it reads (D-246, D-438, D-440).
import type {
	GraphQLInputType,
	GraphQLNamedInputType,
	GraphQLScalarType,
} from 'graphql'
import {
	GraphQLBoolean,
	GraphQLEnumType,
	GraphQLFloat,
	GraphQLID,
	GraphQLInputObjectType,
	GraphQLInt,
	GraphQLList,
	GraphQLNonNull,
	GraphQLString,
} from 'graphql'
import type { SchemaField } from 'ultimabase'
import type { Registry, Scalar } from './registry.ts'
import { scalarType } from './registry.ts'
import { DateTime, DecimalScalar, JSONScalar } from './scalars.ts'

export const list = <T extends GraphQLNamedInputType>(
	type: T,
): GraphQLList<GraphQLNonNull<T>> => new GraphQLList(new GraphQLNonNull(type))

const base = ['equals', 'not', 'in', 'notIn']
const ordered = [...base, 'lt', 'lte', 'gt', 'gte']
const text = [...base, 'contains', 'startsWith', 'endsWith']

/** `QueryMode`: a string filter's operators ignore case (D-140). */
const queryMode = (registry: Registry): GraphQLEnumType =>
	registry.enum(
		'QueryMode',
		() =>
			new GraphQLEnumType({
				name: 'QueryMode',
				values: { insensitive: { value: 'insensitive' } },
			}),
	)

/** The input type of a filter's operator. */
function operand(
	registry: Registry,
	type: GraphQLNamedInputType,
	operator: string,
): GraphQLInputType {
	if (operator === 'mode') return queryMode(registry)
	if (operator === 'path') return list(GraphQLString)
	if (operator.startsWith('string')) return GraphQLString
	return operator === 'in' || operator === 'notIn' ? list(type) : type
}

/** `StringFilter`, `FloatFilter`, `PostStatusFilter`: the kernel's operators. */
function filter(
	registry: Registry,
	type: GraphQLNamedInputType,
	operators: readonly string[],
): GraphQLInputObjectType {
	const name = `${type.name}Filter`
	return registry.input(
		name,
		() =>
			new GraphQLInputObjectType({
				name,
				fields: Object.fromEntries(
					operators.map((operator) => [
						operator,
						{ type: operand(registry, type, operator) },
					]),
				),
			}),
	)
}

/**
 * `PresenceFilter`: a plugin field, `null` or `{ not: null }` (D-404). `not`
 * is JSON so it may be `null`; the kernel refuses any other value.
 */
export const presenceFilter = (registry: Registry): GraphQLInputObjectType =>
	registry.input(
		'PresenceFilter',
		() =>
			new GraphQLInputObjectType({
				name: 'PresenceFilter',
				description: 'A plugin field: null, or { not: null }.',
				fields: { not: { type: JSONScalar } },
			}),
	)

/** Each scalar type's operators: no order on strings, as the kernel. */
const operators: { readonly [T in Scalar['type']]: readonly string[] } = {
	string: [...text, 'mode'],
	number: ordered,
	decimal: ordered,
	dateTime: ordered,
	date: ordered,
	boolean: base,
	// Any JSON, a path into it or not, typed field or not (D-149).
	json: [
		'path',
		...ordered,
		'stringContains',
		'stringStartsWith',
		'stringEndsWith',
		'mode',
		'arrayContains',
		'arrayStartsWith',
		'arrayEndsWith',
	],
	enum: base,
}

/**
 * `StringListFilter`, `FloatListFilter`, `ProductSizesListFilter`: no
 * shorthand, `NOT` gives the opposite (D-120, D-127, D-149).
 */
const listFilter = (
	registry: Registry,
	item: GraphQLScalarType | GraphQLEnumType,
): GraphQLInputObjectType => {
	const name = `${item.name}ListFilter`
	return registry.input(
		name,
		() =>
			new GraphQLInputObjectType({
				name,
				fields: {
					has: { type: item },
					hasSome: { type: list(item) },
					hasEvery: { type: list(item) },
					isEmpty: { type: GraphQLBoolean },
				},
			}),
	)
}

export const scalarFilter = (
	registry: Registry,
	model: string,
	field: Scalar,
): GraphQLInputObjectType => {
	const item = scalarType(registry, model, field)
	if (field.list) return listFilter(registry, item)
	return filter(registry, item, operators[field.type])
}

type Many = Extract<SchemaField, { kind: 'many' }>

/** Whether a field is a view read as a value: an exists, a count, an aggregate. */
export const valued = (field: SchemaField | undefined): boolean =>
	field?.kind === 'many' &&
	(field.exists === true ||
		field.count === true ||
		field.aggregate !== undefined)

/**
 * The type of a view's value: an exists' a boolean, a count's an integer, an
 * aggregate's its field's, but a sum is a decimal or a float, an average a
 * float (D-440).
 */
export function viewType(
	registry: Registry,
	field: Many,
): GraphQLScalarType | GraphQLEnumType {
	if (field.exists === true) return GraphQLBoolean
	const aggregate = field.aggregate
	if (aggregate === undefined) return GraphQLInt
	if (aggregate.operation === 'avg') return GraphQLFloat
	const { fields } = registry.entry(field.target).model
	const read = fields.find(({ name }) => name === aggregate.field)
	// A system field: `id`, `createdAt` or `updatedAt`.
	if (read?.kind !== 'scalar') {
		return aggregate.field === 'id' ? GraphQLID : DateTime
	}
	if (aggregate.operation === 'min' || aggregate.operation === 'max') {
		return scalarType(registry, field.target, read)
	}
	return read.type === 'decimal' ? DecimalScalar : GraphQLFloat
}

/** A system field's filter: `id` unordered, the dates ordered. */
export const systemFilter = (
	registry: Registry,
	name: string,
): GraphQLInputObjectType =>
	name === 'id'
		? filter(registry, GraphQLID, base)
		: filter(registry, DateTime, ordered)

/**
 * A view's filter: an exists' a boolean, a count's an integer's, a minimum's
 * or a maximum's its field's, a sum's or an average's a number's (D-440).
 */
export function viewFilter(registry: Registry, field: Many): GraphQLInputType {
	const aggregate = field.aggregate
	if (field.exists === true) return GraphQLBoolean
	if (aggregate === undefined) return filter(registry, GraphQLInt, ordered)
	const { fields } = registry.entry(field.target).model
	const read = fields.find(({ name }) => name === aggregate.field)
	if (read?.kind !== 'scalar') return systemFilter(registry, aggregate.field)
	if (aggregate.operation === 'min' || aggregate.operation === 'max') {
		return scalarFilter(registry, field.target, read)
	}
	return filter(registry, viewType(registry, field), ordered)
}
