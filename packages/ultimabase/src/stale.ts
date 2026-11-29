// Whether a row read in the open transaction may have changed since (D-426).
import type { ModelInfo } from './schema.ts'
import { openNow } from './transaction.ts'

type Models = ReadonlyMap<string, ModelInfo>

const known = new WeakMap<Models, Map<string, readonly string[]>>()

/**
 * The models whose writes may change a row of `model`: itself, and those its
 * keys follow, as far as they go, since a database cascade may delete or
 * re-key its rows.
 */
function followed(models: Models, model: string): readonly string[] {
	const ofApp = known.get(models) ?? new Map<string, readonly string[]>()
	known.set(models, ofApp)
	const found = ofApp.get(model)
	if (found !== undefined) return found
	const names = new Set([model])
	for (const name of names) {
		const info = models.get(name)
		for (const field of info?.fields.values() ?? []) {
			if (field.kind === 'one') names.add(field.target)
		}
		for (const oneOf of info?.oneOfs.values() ?? []) {
			for (const { target } of oneOf.kinds.values()) names.add(target)
		}
	}
	const all = ['*', ...names]
	ofApp.set(model, all)
	return all
}

/**
 * Whether a write since `stamp`, a count of `writesSoFar()`, may have changed
 * a row of `model`: one to it or to a model its keys follow, or an own
 * statement. Outside a transaction, or without a stamp, it may.
 */
export function changedSince(
	stamp: number | undefined,
	model: ModelInfo,
): boolean {
	const open = openNow()
	if (open === undefined || stamp === undefined) return true
	return followed(open.app.resolved.models, model.name).some(
		(name) => (open.wrote.get(name) ?? 0) > stamp,
	)
}
