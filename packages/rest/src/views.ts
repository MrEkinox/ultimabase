// A view read as a value (D-246, D-438, D-440): an exists, a count or an
// aggregate, read, filtered and sorted as a scalar.
import type { SchemaField } from 'ultimabase'
import { entryOf } from './entries.ts'
import type { Doc } from './openapi-inputs.ts'
import { item } from './openapi-inputs.ts'
import type { Schema } from './openapi.ts'

export type Many = Extract<SchemaField, { readonly kind: 'many' }>

/** Whether `field` is a view read as a value. */
export const valued = (field: SchemaField | undefined): boolean =>
	field?.kind === 'many' &&
	(field.exists === true ||
		field.count === true ||
		field.aggregate !== undefined)

/** The field an aggregate reads, `undefined` for a system field. */
export const aggregated = (
	doc: Doc,
	field: Many,
): Extract<SchemaField, { readonly kind: 'scalar' }> | undefined => {
	const { fields } = entryOf(doc.api, field.target).model
	const read = fields.find(({ name }) => name === field.aggregate?.field)
	return read?.kind === 'scalar' ? read : undefined
}

/**
 * A view's value, by GraphQL's type name: an exists' a boolean, a count's an
 * integer, an aggregate's its field's, but a sum of numbers and an average
 * are a float (D-440).
 */
export function viewValue(
	doc: Doc,
	field: Many,
): { readonly name: string; readonly schema: Schema } {
	if (field.exists === true)
		return { name: 'Boolean', schema: { type: 'boolean' } }
	const aggregate = field.aggregate
	if (aggregate === undefined) {
		return { name: 'Int', schema: { type: 'integer', format: 'int32' } }
	}
	const read = aggregated(doc, field)
	const float = { name: 'Float', schema: { type: 'number' } }
	if (aggregate.operation === 'avg') return float
	// A system field: `id`, `createdAt` or `updatedAt`.
	if (read === undefined) {
		return aggregate.field === 'id'
			? { name: 'ID', schema: { type: 'string' } }
			: { name: 'DateTime', schema: { type: 'string', format: 'date-time' } }
	}
	const sum = aggregate.operation === 'sum' && read.type === 'number'
	return sum ? float : item(doc, field.target, read, 'output')
}
