// The options each field builder and each index takes: another, misspelt or
// of another builder, would be dropped unread (D-495). A plugin's field type
// checks its own (D-122).
import type { FieldDefinition, IndexDefinition } from './definition.ts'
import { Refused } from './errors.ts'

const described = ['description', 'deprecated']
const stored = ['optional', 'default', 'validate', 'dbName', ...described]
const single = ['unique', ...stored]
const listed = ['list', 'size', ...single]
const related = ['optional', 'default', 'dbName', ...described]
const valued = ['from', 'readRule', ...described]

const scalars: Readonly<Record<string, readonly string[]>> = {
	string: ['search', ...listed],
	number: ['integer', ...listed],
	decimal: ['precision', 'scale', ...single],
	json: stored,
	enum: listed,
}

const others: Readonly<Record<string, readonly string[]>> = {
	one: ['from', 'inverse', 'within', 'onDelete', ...related],
	many: ['inverse', 'from', 'within', 'size', 'readRule', ...described],
	exists: valued,
	count: ['distinct', ...valued],
	aggregate: ['field', ...valued],
	oneOf: ['optional', 'onDelete', ...described],
	virtual: ['input', 'needs', 'lazy', ...described],
}

const indexKeys = ['fields', 'unique', 'contains', 'mode', 'where', 'nulls']

/** The key of `given` that `known` does not name, unless it holds nothing. */
const unknownKey = (given: object, known: readonly string[]) =>
	Object.entries(given).find(
		([key, value]) => value !== undefined && !known.includes(key),
	)?.[0]

/** Refuses an option the builder of the field `at` does not take. */
export function knownOptions(at: string, field: FieldDefinition): void {
	const [builder, known] =
		field.kind === 'scalar'
			? [field.type, scalars[field.type] ?? single]
			: [
					field.kind === 'aggregate' ? field.operation : field.kind,
					others[field.kind] ?? [],
				]
	if (field.options['unique'] === 'insensitive' && builder !== 'string') {
		throw new Refused(`${at}: unique: 'insensitive' takes a string field.`)
	}
	const option = unknownKey(field.options, known)
	if (option === undefined) return
	throw new Refused(
		`${at}: f.${builder === 'enum' ? 'enumOf' : builder} takes no ${option}, only ${known.join(', ')}.`,
	)
}

/** A copy of an index, refused when a key of it is none an index has. */
export function knownIndex(
	at: string,
	index: IndexDefinition,
): IndexDefinition {
	const key = unknownKey(index, indexKeys)
	if (key === undefined) return { ...index, fields: [...index.fields] }
	throw new Refused(
		`${at}: an index takes no ${key}, only ${indexKeys.join(', ')}.`,
	)
}
