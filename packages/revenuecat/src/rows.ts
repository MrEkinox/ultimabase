// The subscription and purchase rows a sync writes (D-465): read at once,
// and each written on a change only.
import { M, RevenueCatCustomer } from './models.ts'
import type { Billing, Row } from './running.ts'

const connect = (id: string) => ({ connect: { id } })

const same = (value: unknown, held: unknown): boolean => {
	if (value instanceof Date && held instanceof Date) {
		return value.getTime() === held.getTime()
	}
	if (Array.isArray(value) && Array.isArray(held)) {
		return (
			value.length === held.length && value.every((one, at) => one === held[at])
		)
	}
	return value === held
}

const payerIdOf = (row: Row): unknown => Reflect.get(Object(row['payer']), 'id')

/** The rows of `records`, read at once, by their RevenueCat id. */
export async function rowsOf(
	model: Billing | undefined,
	records: readonly { readonly id: string }[],
): Promise<ReadonlyMap<unknown, Row>> {
	if (model === undefined || records.length === 0) return new Map()
	const where = { revenueCatId: { in: records.map(({ id }) => id) } }
	// The payer's id, to tell a transfer.
	const include = { payer: { select: { id: true } } }
	const rows = await model.queries.findMany({ where, include }, M)
	return new Map(rows.map((row) => [row['revenueCatId'], row]))
}

/**
 * Creates the row of `revenueCatId`, or updates `row` when a value changed
 * or it moved to another payer: a sync that finds it unchanged writes
 * nothing, so the model's hooks run on a change only.
 */
export async function save(
	model: Billing,
	revenueCatId: string,
	row: Row | undefined,
	payer: string,
	readAt: number,
	data: Readonly<Record<string, unknown>>,
): Promise<void> {
	if (row === undefined) {
		const create = { ...data, revenueCatId, payer: connect(payer) }
		await model.queries.create({ data: create }, M)
		return
	}
	const holder = payerIdOf(row)
	const moved = holder !== payer
	if (moved && typeof holder === 'string') {
		// A sync that read before the holder's last one read an older state.
		const where = { payer: holder }
		const other = await RevenueCatCustomer.findUnique({ where }, M)
		if ((other?.syncedAt?.getTime() ?? 0) > readAt) return
	}
	const changed = Object.entries(data).some(([k, v]) => !same(v, row[k]))
	if (!moved && !changed) return
	const update = moved ? { ...data, payer: connect(payer) } : data
	await model.queries.update({ where: { id: row.id }, data: update }, M)
}
