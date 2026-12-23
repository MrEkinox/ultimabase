// `upsert`: the update of the row its `where` finds, or the create of it
// (D-142); without a stored row to load, a check stands for its read (D-341).
// An empty update writes nothing to the row it finds (D-505).
import { PublicError } from './errors.ts'
import { given } from './query-context.ts'
import { oneKeys } from './query-args.ts'
import type { ModelInfo } from './schema.ts'
import { operationsOf } from './number-update.ts'
import type { Commit, Store } from './transaction.ts'
import type { Context } from './query-context.ts'
import type { Draft } from './write-data.ts'
import { issueOf, readSent } from './write-data.ts'
import { missing, targets, unloadedBy } from './write-target.ts'
import { creating, returned, unloaded, unloads, updating } from './writes.ts'
import { raceable } from './race.ts'
import { mayRace } from './section.ts'
import { filled } from './partial-target.ts'
import { isEmpty, untouched } from './untouched.ts'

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
	if (isEmpty(draft, operations)) {
		const row = await untouched(context, store, where, returnedAt)
		return row === undefined ? created() : { row, created: false }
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
