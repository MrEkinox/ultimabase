// A payer's RevenueCat customer (D-465 point 3): one row per payer in
// `RevenueCatCustomer`, created on its first sync. RevenueCat creates the
// customer itself, when the SDK first names the payer's id.
import type { RecordOf } from 'ultimabase'
import { PublicError } from 'ultimabase'
import { M, RevenueCatCustomer } from './models.ts'
import type { Billing, Row } from './running.ts'

export type Customer = RecordOf<typeof RevenueCatCustomer>

/** The payer's row, read as Master, or `NOT_FOUND`. */
export async function payerRow(
	payer: Billing['payer'],
	id: string,
): Promise<Row> {
	const row = await payer.queries.findUnique({ where: { id } }, M)
	if (row !== null) return row
	throw new PublicError('NOT_FOUND', `No ${payer.name} matches payer.`, {
		details: { model: payer.name },
	})
}

/** The payer's customer row, created on its first use. */
export async function customerRow(payer: string): Promise<Customer> {
	const where = { payer }
	const held = await RevenueCatCustomer.findUnique({ where }, M)
	if (held !== null) return held
	try {
		return await RevenueCatCustomer.create({ data: where }, M)
	} catch (error) {
		// Another call created it first.
		if (!(error instanceof PublicError && error.code === 'UNIQUE_VIOLATION')) {
			throw error
		}
		return RevenueCatCustomer.findUniqueOrThrow({ where }, M)
	}
}
