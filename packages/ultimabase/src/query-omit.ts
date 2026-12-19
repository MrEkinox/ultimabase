// What a read's `omit` leaves out of its rows (D-135): scalar and system
// fields, and a virtual read by default.
import { InvalidQuery } from './errors.ts'
import { entries, systemFields, unknownKey } from './query-where.ts'
import type { ModelInfo } from './schema.ts'

/** The scalar and system fields `omit` leaves out of the rows (D-135). */
export function omitted(
	model: ModelInfo,
	omit: unknown,
	path: string,
): Set<string> {
	const names = new Set<string>()
	if (omit === undefined) return names
	for (const [name, value] of entries(omit, path)) {
		const where = `${path}.${name}`
		const field = model.fields.get(name)
		const scalar =
			field === undefined
				? systemFields.includes(name) || model.virtuals.get(name)?.default
				: field.kind === 'scalar'
		if (scalar !== true) throw unknownKey(where, model.name)
		if (typeof value !== 'boolean') {
			throw new InvalidQuery(where, `${where} must be a boolean.`)
		}
		if (value) names.add(name)
	}
	return names
}
