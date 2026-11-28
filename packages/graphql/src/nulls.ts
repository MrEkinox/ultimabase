// GraphQL has one word, null, for a value left out and a value cleared. A
// function's input property that is optional but refuses null reads a null
// as left out, at any depth (#375); generated mutations keep null as clear.
import type { GraphQLInputType } from 'graphql'
import { getNullableType, isInputObjectType, isListType } from 'graphql'

/** The extension that marks an input field whose null means left out. */
export const absentWhenNull = { ultimabaseAbsentWhenNull: true } as const

type Fields = {
	readonly [name: string]: {
		readonly type: GraphQLInputType
		readonly extensions?: { readonly [key: string]: unknown } | null | undefined
	}
}

const isRecord = (value: unknown): value is { [key: string]: unknown } =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

function walk(value: unknown, type: GraphQLInputType): unknown {
	const inner = getNullableType(type)
	if (isListType(inner) && Array.isArray(value)) {
		return value.map((item) => walk(item, inner.ofType))
	}
	if (isInputObjectType(inner) && isRecord(value)) {
		return withoutNulls(value, inner.getFields())
	}
	return value
}

/** `values` without the nulls its marked fields read as left out. */
export function withoutNulls(
	values: { readonly [name: string]: unknown },
	fields: Fields,
): { [name: string]: unknown } {
	const kept: { [name: string]: unknown } = {}
	for (const [name, field] of Object.entries(fields)) {
		if (!(name in values)) continue
		const value = values[name]
		const absent = field.extensions?.['ultimabaseAbsentWhenNull'] === true
		if (value !== null || !absent) kept[name] = walk(value, field.type)
	}
	return kept
}
