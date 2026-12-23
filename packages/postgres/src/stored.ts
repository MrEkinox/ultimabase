// What the database keeps of its own state (D-105): the snapshot its tables
// match, and the files `migrate deploy` applied.
import type { Kysely, Transaction } from 'kysely'
import { sql } from 'kysely'
import type { Stored } from 'ultimabase'

export async function store(
	trx: Transaction<object>,
	to: unknown,
	by: Stored['by'],
): Promise<void> {
	await sql`insert into ultimabase_schema (id, snapshot, written_by, written_at)
		values (1, ${JSON.stringify(to)}::jsonb, ${by}, now())
		on conflict (id) do update set snapshot = excluded.snapshot,
		written_by = excluded.written_by, written_at = excluded.written_at`.execute(trx)
}

const isApplied = (value: unknown): value is Stored['applied'] =>
	Array.isArray(value) &&
	value.every(
		(item: unknown) =>
			typeof item === 'object' &&
			item !== null &&
			'name' in item &&
			typeof item.name === 'string' &&
			'checksum' in item &&
			typeof item.checksum === 'string' &&
			(!('schema' in item) || typeof item.schema === 'string'),
	)

/**
 * The stored snapshot and the applied files, in one query. A deploy that
 * stopped before it stored its snapshot leaves files and no snapshot.
 */
export async function stored(db: Kysely<object>): Promise<Stored | undefined> {
	try {
		const { rows } = await sql<{
			snapshot: unknown
			written_by: unknown
			applied: unknown
		}>`select
			(select snapshot from ultimabase_schema) as snapshot,
			(select written_by from ultimabase_schema) as written_by,
			(select coalesce(json_agg(json_strip_nulls(json_build_object('name', name, 'checksum', checksum, 'schema', schema_hash)) order by name), '[]')
				from ultimabase_migrations) as applied`.execute(db)
		const [row] = rows
		const { snapshot, written_by: by, applied } = row ?? {}
		if (!isApplied(applied)) throw new Error('ultimabase_migrations is broken.')
		if (snapshot === null && applied.length === 0) return undefined
		return {
			snapshot: snapshot ?? undefined,
			by: by === 'sync' ? 'sync' : 'deploy',
			applied,
		}
	} catch (error) {
		if (error instanceof Error && 'code' in error && error.code === '42P01') {
			return undefined
		}
		throw error
	}
}
