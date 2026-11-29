// A savepoint in an open transaction (D-417): when `run` throws, the
// transaction rolls back to it and goes on. Nested ones shadow its name, as
// PostgreSQL allows: each release or rollback ends the latest.
import type { Transaction } from 'kysely'
import { sql } from 'kysely'

export async function savepoint<R>(
	trx: Transaction<object>,
	run: () => Promise<R>,
): Promise<R> {
	await sql`savepoint ultimabase_write`.execute(trx)
	try {
		const result = await run()
		await sql`release savepoint ultimabase_write`.execute(trx)
		return result
	} catch (error) {
		await sql`rollback to savepoint ultimabase_write`.execute(trx)
		throw error
	}
}
