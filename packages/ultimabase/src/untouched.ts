// An update of nothing (D-505): its rows as they are, once the update rules
// allow it. No change is written, so no hook runs and no live query wakes.
import type { Filter, Order, Row } from './adapter.ts'
import { PublicError } from './errors.ts'
import type { Operations } from './number-update.ts'
import type { Plan } from './query-args.ts'
import type { Context } from './query-context.ts'
import { first, shapedRows } from './query-context.ts'
import { byIds } from './query-where.ts'
import { alone } from './race.ts'
import type { Store } from './transaction.ts'
import type { Draft } from './write-data.ts'
import { rowChecks } from './write-filter.ts'
import { guarded, missing } from './write-target.ts'

// In id order, so two calls on the same rows wait instead of deadlocking.
export const orderBy: readonly Order[] = [{ field: 'id', direction: 'asc' }]

/** Whether an update names no field to change. */
export const isEmpty = (draft: Draft, operations: Operations): boolean =>
	Object.keys(draft).length === 0 && operations.size === 0

/**
 * The rows `where` selects, in `id` order: their ids, or with `at` as it
 * shapes them. One row the update rule refuses fails them all (D-133).
 */
export async function untouchedRows(
	context: Context,
	store: Store,
	where: Filter,
	at?: Plan,
): Promise<readonly unknown[]> {
	const { model, scope } = context
	const { access } = scope
	const { name } = model
	const read = { model: name, ...(at?.read ?? { fields: ['id'] }), orderBy }
	const all = { ...read, where }
	let rows: readonly Row[]
	if (access === undefined) {
		rows = alone()
			? await store.last({ checks: [], changes: [], read: all })
			: await store.find({ ...all, lock: 'update' })
	} else {
		// A rule reads the row whole, its relations as stored.
		rows = await store.find({ model: name, where, orderBy, lock: 'update' })
		for (const record of rows) {
			access.allow(model, 'update', { record, data: {} })
		}
		await rowChecks(access).verify(store, 'before')
		if (rows.length > 0 && (at?.read.include || at?.read.count)) {
			rows = await store.find({ ...read, where: byIds(rows.map(idOf)) })
		}
	}
	if (at === undefined) return rows.map(idOf)
	return shapedRows(context, store, rows, at.shape)
}

const idOf = (row: Row): string => row.id

/** The row a unique `where` finds; `undefined` when it finds none. */
export async function untouched(
	context: Context,
	store: Store,
	where: Filter,
	at: Plan,
): Promise<unknown> {
	const { model, scope } = context
	const { access } = scope
	const empty = { data: {}, by: where }
	// Whether the rules allow it without the row, as D-342 says.
	if (!alone() || access?.allowsUnloaded(model, 'update', empty) === false) {
		const [row] = await untouchedRows(context, store, where, at)
		return row
	}
	// One statement, whose checks and read see the same rows: no lock.
	const absent = new PublicError('NOT_FOUND', missing(model.name))
	const present = { check: { model: model.name, where, count: 1 } }
	const { before } = rowChecks(access)
	const guards =
		before.length === 0
			? []
			: [{ ...present, message: '', refuse: () => absent }, ...before]
	const checks = guards.map(({ check }) => ({
		model: check.model,
		where: check.where,
		count: check.count,
	}))
	const read = { model: model.name, ...at.read, where, take: 1 }
	try {
		const rows = await guarded(
			store.last({ checks, changes: [], read }),
			guards,
		)
		return rows.length === 0
			? undefined
			: await first(context, store, rows, at.shape)
	} catch (error) {
		if (error === absent) return undefined
		throw error
	}
}
