// A create that races another (D-417): two callers find no row, both create
// it, and the later create fails on the unique index. Its run is undone, to a
// savepoint or with the transaction it began, and runs once more: it then
// finds the row the other created, as if it had come second.
import { AsyncLocalStorage } from 'node:async_hooks'
import { Conflict, UniqueViolation } from './adapter.ts'
import { PublicError } from './errors.ts'
import type { Section } from './section.ts'
import { keyOf, within } from './section.ts'
import type { Touched } from './sizes.ts'
import type { Open } from './transaction.ts'
import { joinedBy, openNow } from './transaction.ts'

/**
 * The savepoints a transaction takes at most: PostgreSQL caches 64
 * subtransactions per transaction, and past them every snapshot of the
 * database slows while it runs (D-417).
 */
const savepoints = 64

/** Set while a run runs once more: it does not run a third time. */
const again = new AsyncLocalStorage<true>()

/** Whether `error` is the unique violation of an index `section` races on. */
function raced(error: unknown, section: Section): boolean {
	if (section.beside || !(error instanceof PublicError)) return false
	const { cause } = error
	return (
		error.code === 'UNIQUE_VIOLATION' &&
		cause instanceof UniqueViolation &&
		section.keys.has(keyOf(cause.model, cause.fields))
	)
}

/** A copy of the parents the transaction's writes locked so far (D-242). */
const touchedOf = (open: Open): Touched =>
	new Map([...open.touched].map(([bound, ids]) => [bound, new Set(ids)]))

/**
 * Whether the running write opened its own transaction, for one statement;
 * a write that joined it, as a hook's, did not (D-428).
 */
export function alone(): boolean {
	const open = openNow()
	return open?.owner === true && joinedBy.getStore() !== open
}

/**
 * Runs `run`, which may create a row a unique `where` found none of; when
 * that create fails on the index because another created the row meanwhile,
 * undoes `run` and runs `rerun` once (D-417). A serializable transaction
 * runs again instead, as on a conflict (D-179): its snapshot never sees the
 * row. A statement of the transaction that runs beside `run`, an adapter
 * without savepoints, or a transaction past its savepoints, keeps the
 * violation.
 */
export async function raceable<R>(
	run: () => Promise<R>,
	rerun: () => Promise<R>,
): Promise<R> {
	const open = openNow()
	if (open === undefined || open.raced || again.getStore() === true) {
		return run()
	}
	// The statement that opened its transaction runs again whole, without a
	// savepoint; a write that joined it, as a hook's, rolls back to one (D-428).
	const tx = open.serializable || alone() ? undefined : await open.tx
	if (tx !== undefined) {
		if (tx.savepoint === undefined || open.savepoints === savepoints) {
			return run()
		}
		open.savepoints += 1
	}
	const section: Section = { beside: false, keys: new Set() }
	const chain = [...(within.getStore() ?? []), section]
	const inside = async () => within.run(chain, run)
	const { failure } = open
	const commits = open.commits.length
	const touched = touchedOf(open)
	open.sections.add(section)
	try {
		return await (tx?.savepoint === undefined ? inside() : tx.savepoint(inside))
	} catch (error) {
		if (!raced(error, section)) throw error
		if (open.serializable) throw new Conflict({ cause: error })
	} finally {
		open.sections.delete(section)
	}
	if (tx === undefined) {
		// The statement's own, or begun by `run`: all of it rolls back.
		const begun = await open.tx
		open.tx = undefined
		await begun?.rollback()
	}
	open.failure = failure
	open.commits.length = commits
	open.touched.clear()
	for (const [bound, ids] of touched) open.touched.set(bound, ids)
	return again.run(true, rerun)
}

/** Whether `args` hold a `connectOrCreate`, at any depth (D-417). */
export function connects(args: unknown): boolean {
	const pending = [args]
	while (pending.length > 0) {
		const value = pending.pop()
		if (typeof value !== 'object' || value === null) continue
		if (value instanceof Date || ArrayBuffer.isView(value)) continue
		if ('connectOrCreate' in value && !Array.isArray(value)) return true
		for (const inner of Object.values(value)) pending.push(inner)
	}
	return false
}
