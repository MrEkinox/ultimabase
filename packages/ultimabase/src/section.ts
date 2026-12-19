// A run that may race another on a unique index (D-417), and the statements
// of its transaction that run beside it.
import { AsyncLocalStorage } from 'node:async_hooks'
import { partialOf } from './partial-target.ts'
import { isObject } from './query-values.ts'
import type { ModelInfo } from './schema.ts'

/** A run that may race another on a unique index (D-417). */
export type Section = {
	/** A statement of its transaction ran while it ran, from outside it. */
	beside: boolean
	/** The unique indexes it may race on, as `keyOf` names them. */
	readonly keys: Set<string>
}

/** The sections the running code is inside, the innermost last. */
export const within: AsyncLocalStorage<readonly Section[]> =
	new AsyncLocalStorage()

/** A model's unique index, by its fields in any order. */
export const keyOf = (model: string, fields: readonly string[]): string =>
	JSON.stringify([model, fields.toSorted()])

/**
 * Notes that the create of a `model` row the unique `where` found none of
 * may race another create of it (D-417).
 */
export function mayRace(model: ModelInfo, where: unknown): void {
	// A partial index's violation names its fields, not its filter (D-454).
	const fields =
		partialOf(model, where, false)?.fields ??
		Object.keys(isObject(where) ? where : {})
	within.getStore()?.at(-1)?.keys.add(keyOf(model.name, fields))
}

/** Marks the running `sections` a statement from outside them runs beside. */
export function stated(sections: ReadonlySet<Section>): void {
	if (sections.size === 0) return
	const inside = within.getStore() ?? []
	for (const section of sections) {
		if (!inside.includes(section)) section.beside = true
	}
}
