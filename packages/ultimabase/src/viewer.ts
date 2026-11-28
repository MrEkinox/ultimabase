// `viewer` (D-189): a relation filter on the user model that the kernel
// reads with the caller, its user model and id (D-411).
import { InvalidQuery } from './errors.ts'
import type { FieldInfo, ModelInfo } from './schema.ts'

/** Stands for any user model: startup's viewer, to find what `viewer` pins. */
export const anyUserModel: unique symbol = Symbol('any user model')

/** The caller `viewer` reads: its user model and id (D-411). */
export type Viewer = {
	readonly model: string | typeof anyUserModel
	readonly id: string
}

/**
 * `viewer` as the operator and filter it stands for (D-189): the caller's
 * user, or no row when the caller is no user of the target (D-411).
 */
export function viewerOperand(
	model: ModelInfo,
	field: Extract<FieldInfo, { readonly kind: 'one' | 'many' }>,
	target: ModelInfo,
	operand: unknown,
	at: string,
	viewer: Viewer | undefined,
): [string, unknown] {
	if (target.kind === undefined) {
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
	// A caller of another user model is never the viewer, whatever its id.
	const mine =
		viewer !== undefined &&
		(viewer.model === anyUserModel || viewer.model === target.name)
	return [operator, mine ? { id: { equals: viewer.id } } : { OR: [] }]
}
