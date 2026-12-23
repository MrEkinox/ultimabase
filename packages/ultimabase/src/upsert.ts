// `upsert`: the update of the row its `where` finds, or the create of it
// (D-142); without a stored row to load, a check stands for its read (D-341).
// An empty update writes nothing to the row it finds (D-505).
import type { Filter, Nested, Row } from './adapter.ts'
import { PublicError } from './errors.ts'
import { first, given } from './query-context.ts'
import type { Shape } from './query-args.ts'
import { oneKeys } from './query-args.ts'
import { byId } from './query-where.ts'
import type { ModelInfo } from './schema.ts'
import { operationsOf } from './number-update.ts'
import type { Commit, Store } from './transaction.ts'
import type { Context } from './query-context.ts'
import type { Draft } from './write-data.ts'
import { issueOf, readSent } from './write-data.ts'
import { guarded, missing, targets, unloadedBy } from './write-target.ts'
import { creating, returned, unloaded, unloads, updating } from './writes.ts'
import { alone, raceable } from './race.ts'
import { mayRace } from './section.ts'
import { filled } from './partial-target.ts'
import { rowChecks } from './write-filter.ts'

/**
 * Whether checking the update data before its row is found could refuse it
 * or run code: a value that does not fit its field, a `validate` or a plugin
 * schema. Only the update checks it (D-142).
 */
const checks = (model: ModelInfo, draft: Draft): boolean =>
	Object.entries(draft).some(([name, value]) => {
		const field = model.fields.get(name)
		if (field?.kind !== 'scalar' || value === null) return false
		return (
			field.codec !== undefined ||
			field.options['validate'] !== undefined ||
			issueOf(value, field) !== undefined
		)
	})

/**
 * The row `where` finds, as it is, once the update rules allow an update of
 * nothing (D-505); none when it finds none.
 */
async function untouched(
	context: Context,
	store: Store,
	where: Filter,
	at: { readonly read: Nested; readonly shape: Shape },
): Promise<{ readonly row: unknown } | undefined> {
	const { model, scope } = context
	const { access } = scope
	const read = { model: model.name, ...at.read, where, take: 1 }
	const empty = { data: {}, by: where }
	// Whether the rules allow it without the row, as D-342 says.
	const unread = access?.allowsUnloaded(model, 'update', empty) ?? true
	const ruled = rowChecks(unread ? access : undefined)
	const shaped = async (row: Row) => ({
		row: await first(context, store, [row], at.shape),
	})
	if (unread && alone()) {
		// One statement, whose checks and read see the same rows: no lock.
		const absent = new PublicError('NOT_FOUND', missing(model.name))
		const present = { check: { model: model.name, where, count: 1 } }
		const guards =
			ruled.before.length === 0
				? []
				: [{ ...present, message: '', refuse: () => absent }, ...ruled.before]
		const unlocked = guards.map(({ check }) => ({
			model: check.model,
			where: check.where,
			count: check.count,
		}))
		const write = { checks: unlocked, changes: [], read }
		try {
			const [row] = await guarded(store.last(write), guards)
			return row && (await shaped(row))
		} catch (error) {
			if (error === absent) return undefined
			throw error
		}
	}
	// A rule that reads the row reads it whole, its relations as stored.
	const whole = { model: model.name, where, take: 1 }
	const locked = { ...(unread ? read : whole), lock: 'update' } as const
	const [row] = await store.find(locked)
	if (row === undefined) return undefined
	if (unread) {
		await ruled.verify(store, 'before')
		return shaped(row)
	}
	access?.allow(model, 'update', { record: row, data: {} })
	await rowChecks(access).verify(store, 'before')
	if (!at.read.include && !at.read.count) return shaped(row)
	const [again] = await store.find({ ...read, where: byId(row.id) })
	return again && shaped(again)
}

/** The row an upsert returns, and whether it created it (D-142). */
export type Upserted = { readonly row: unknown; readonly created: boolean }

/**
 * Updates the row `where` targets, or creates it when the caller finds
 * none: the branch that runs is a plain update or create (D-142), but for
 * an empty update, which writes nothing (D-505).
 */
export async function upsert(
	context: Context,
	store: Store,
	commits: Commit[],
	args: unknown,
): Promise<Upserted> {
	const { model } = context
	const found = given(
		args,
		model.name,
		['where', 'create', 'update', ...oneKeys],
		['where', 'create', 'update'],
	)
	const returnedAt = await returned(context, found)
	// Both data are checked, whichever runs.
	const create = filled(
		model,
		found.get('where'),
		found.get('create'),
		'create',
	)
	const creation = readSent(context, create, true)
	const draft = readSent(context, found.get('update'), false)
	const operations = operationsOf(model, draft)
	const { targetOnly, where } = await targets(context, found, 'update')
	const data = { draft, operations }
	// Another create of the row meanwhile fails on its unique index: the
	// upsert runs once more, and finds it (D-417).
	const created = async (): Promise<Upserted> =>
		raceable(
			async () => {
				mayRace(model, found.get('where'))
				const at = returnedAt
				return {
					row: await creating(context, store, commits, creation, at),
					created: true,
				}
			},
			async () => upsert(context, store, commits, args),
		)
	if (Object.keys(draft).length === 0 && operations.size === 0) {
		const kept = await untouched(context, store, where, returnedAt)
		return kept === undefined ? created() : { ...kept, created: false }
	}
	const by = unloadedBy(model, found.get('where'), targetOnly, draft)
	// A missing row costs a failed check, then the create.
	// The rules run last: they record the checks the write then runs.
	if (by !== undefined && !checks(model, draft) && unloads(context, data, by)) {
		const absent = new PublicError('NOT_FOUND', missing(model.name))
		const at = { by, where, ...returnedAt }
		const changed = await unloaded(context, store, commits, data, at, absent)
		if (changed !== absent && changed !== null) {
			return { row: changed, created: false }
		}
		return created()
	}
	const [row] = await store.find({
		model: model.name,
		where,
		take: 1,
		lock: 'update',
	})
	if (row === undefined) return created()
	const at = { row, ...returnedAt }
	const changed = await updating(context, store, commits, data, at)
	return { row: changed, created: false }
}
