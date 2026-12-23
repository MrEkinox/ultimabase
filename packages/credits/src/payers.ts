// Which payers of a payment plugin's customers are still there (D-503).
import { master } from 'ultimabase'
import { storedRows } from 'ultimabase/internal'

/** A payer model: its name, and its queries. */
export interface PayerModel {
	readonly name: string
	readonly queries: {
		findMany(
			args: object,
			options: object,
		): Promise<readonly { readonly id: string }[]>
	}
}

const idsOf = (rows: readonly { readonly id: string }[]): Set<string> =>
	new Set(rows.map(({ id }) => id))

/**
 * Among `ids`, the payers an ordinary read finds, and those whose row is
 * deleted for good. One in neither is hidden by a plugin, as soft delete
 * hides its trash: it may come back, so it is not gone.
 */
export async function payersAmong(
	{ name, queries }: PayerModel,
	ids: readonly string[],
): Promise<{
	readonly found: ReadonlySet<string>
	readonly gone: ReadonlySet<string>
}> {
	const where = { id: { in: ids } }
	const args = { where, select: { id: true } }
	const found =
		ids.length === 0
			? new Set<string>()
			: idsOf(await queries.findMany(args, { as: master }))
	const missing = ids.filter((id) => !found.has(id))
	if (missing.length === 0) return { found, gone: new Set() }
	// Read past the plugins' filters, and only when a payer is missing.
	const read = { where: { id: { in: missing } }, fields: ['id'] }
	const kept = idsOf(await storedRows(name, read))
	return { found, gone: new Set(missing.filter((id) => !kept.has(id))) }
}
