// Whether a row read in the open transaction may have changed since (D-426,
// D-430).
import type { ModelInfo } from './schema.ts'
import { openNow } from './transaction.ts'

/**
 * Whether a write since `stamp`, a count of `writesSoFar()`, may have changed
 * a row of `model`: one to it, or an own statement. Outside a transaction, or
 * without a stamp, it may.
 */
export function changedSince(
	stamp: number | undefined,
	model: ModelInfo,
): boolean {
	const open = openNow()
	if (open === undefined || stamp === undefined) return true
	const since = (name: string) => (open.wrote.get(name) ?? 0) > stamp
	return since(model.name) || since('*')
}
