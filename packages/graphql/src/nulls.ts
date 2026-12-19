// GraphQL has one word, null, for a value left out and a value cleared. A
// function's input property that is optional but refuses null reads a null
// as left out, at any depth (#375); generated mutations keep null as clear.
// A property required but nullable is optional, and left out reads null (#468).
import type { GraphQLInputType } from 'graphql'
import { getNullableType, isInputObjectType, isListType } from 'graphql'

/** The extension that marks an input field's null as left out, or its absence as null. */
export const nulls = (read: Read): { readonly ultimabaseNulls: Read } => ({
	ultimabaseNulls: read,
})
type Read = 'dropped' | 'filled'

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

/** `values` with the nulls its marked fields drop or fill. */
export function withoutNulls(
	values: { readonly [name: string]: unknown },
	fields: Fields,
): { [name: string]: unknown } {
	const kept: { [name: string]: unknown } = {}
	for (const [name, field] of Object.entries(fields)) {
		const read = field.extensions?.['ultimabaseNulls']
		if (!(name in values)) {
			if (read === 'filled') kept[name] = null
		} else if (values[name] !== null || read !== 'dropped') {
			kept[name] = walk(values[name], field.type)
		}
	}
	return kept
}
