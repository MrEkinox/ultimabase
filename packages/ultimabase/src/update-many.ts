// `updateMany` (D-133): what an `update` runs, on each row its `where`
// selects, all or nothing; one write when nothing needs the rows (D-99).
// `updateManyAndReturn` returns them in `id` order, each as `update` does
// (D-149).
import { append } from './append.ts'
import { recordOf } from './access.ts'
import type { Change, Filter, Row } from './adapter.ts'
import { InvalidQuery } from './errors.ts'
import type { Event } from './hooks.ts'
import { mostRows, rereads, runHook, settle } from './hooks.ts'
import type { Operations } from './number-update.ts'
import { computeOn, operationsOf, inRange, validates } from './number-update.ts'
import type { Plan as Shaped } from './query-args.ts'
import { oneKeys } from './query-args.ts'
import type { Context } from './query-context.ts'
import { filtered, given, shapedRows } from './query-context.ts'
import { byIds, entries } from './query-where.ts'
import { updatePlan } from './query-write.ts'
import type { ModelInfo } from './schema.ts'
import { listIssue } from './sizes.ts'
import { changedSince } from './stale.ts'
import type { Commit, Store } from './transaction.ts'
import { writesSoFar } from './transaction.ts'
import type { Draft } from './write-data.ts'
import { invalid, prepared, readData } from './write-data.ts'
import type { Plan } from './write-plan.ts'
import { updated } from './write-plan.ts'
import { checkedWrite, guarded } from './write-target.ts'
import { rowChecks } from './write-filter.ts'
import { writingOf } from './writing.ts'
import { returned } from './writes.ts'
import { isEmpty, orderBy, untouchedRows } from './untouched.ts'

/** The scalar data of the rows, as `update` reads it (D-133 point 2). */
function scalarData(context: Context, data: unknown): Draft {
	const { models, model } = context
	for (const [name] of entries(data, 'data')) {
		if (model.fields.get(name)?.kind === 'scalar') continue
		if (!model.fields.has(name) && !model.oneOfs.has(name)) continue
		const path = `data.${name}`
		throw new InvalidQuery(
			path,
			`${path} is a relation, which updateMany does not write.`,
		)
	}
	return readData(models, model, data, false)
}

/** The plan's update, spread to every row `where` selects. */
function spread(plan: Plan, where: Filter): Change[] {
	return plan.steps.flatMap((step) =>
		step.kind === 'update' ? [{ ...step, where }] : [],
	)
}

/** A row, its own copy of the data, and the data the rules saw (D-133). */
type Item = {
	readonly row: Row
	readonly draft: Draft
	readonly sent: Readonly<Draft>
}

/** Rows whose data came out the same, and the operations the write computes. */
type Group = {
	readonly draft: Draft
	readonly operations: Operations
	readonly items: [Item, ...Item[]]
}

/**
 * A value as a key (D-347): a date by its time, another object by its
 * reference, so that rows share a statement only when their values are.
 */
function valueKey(value: unknown, objects: Map<object, number>): unknown {
	if (value instanceof Date) return ['d', value.getTime()]
	if (typeof value !== 'object' || value === null) {
		return [typeof value, Object.is(value, -0) ? '-0' : String(value)]
	}
	objects.set(value, objects.get(value) ?? objects.size)
	return ['o', objects.get(value)]
}

/**
 * A row's data after its hooks: a number or list they left as computed is
 * computed by the write again, the row being locked, so rows share one
 * statement.
 */
function settled(item: Item, operations: Operations): Omit<Group, 'items'> {
	const left = new Map(operations)
	const draft: Draft = { ...item.draft }
	for (const name of operations.keys()) {
		if (Object.is(item.draft[name], item.sent[name])) delete draft[name]
		else left.delete(name)
	}
	return { draft, operations: left }
}

/** The rows by data; one a hook gave a relation write is planned alone. */
function grouped(
	model: ModelInfo,
	items: readonly Item[],
	operations: Operations,
) {
	const groups = new Map<unknown, Group>()
	const objects = new Map<object, number>()
	for (const item of items) {
		const each = settled(item, operations)
		const names = Object.keys(each.draft).toSorted()
		const scalars = names.every((n) => model.fields.get(n)?.kind === 'scalar')
		const values = names.map((n) => [n, valueKey(each.draft[n], objects)])
		const key = scalars
			? JSON.stringify([values, [...each.operations.keys()]])
			: Symbol()
		const found = groups.get(key)
		if (found === undefined) groups.set(key, { ...each, items: [item] })
		else found.items.push(item)
	}
	return groups.values()
}

/**
 * A list its operation left is computed by the write, so that `settled` takes
 * it out of what the plan checks: its `size` is checked here (D-281).
 */
function checkSizes(
	model: ModelInfo,
	draft: Draft,
	operations: Operations,
): void {
	const issues = [...operations.keys()].flatMap((name) => {
		const field = model.fields.get(name)
		const message =
			field?.kind === 'scalar' ? listIssue(field.size, draft[name]) : undefined
		return message === undefined ? [] : [{ path: [name], message }]
	})
	if (issues.length > 0) throw invalid(issues)
}

/**
 * Each row through the update rule and hooks, then their writes (D-133):
 * the rows changed, or with `at` as it shapes them.
 */
async function lockedRows(
	context: Context,
	store: Store,
	commits: Commit[],
	data: { readonly draft: Draft; readonly operations: Operations },
	where: Filter,
	at: Shaped | undefined,
): Promise<readonly unknown[]> {
	const { model, caller, scope } = context
	const { operations } = data
	const rows = await store.find({
		model: model.name,
		where,
		orderBy,
		lock: 'update',
	})
	const items = rows.map((row): Item => {
		const draft: Draft = { ...data.draft }
		computeOn(model, row, draft, operations)
		return { row, draft, sent: { ...draft } }
	})
	// One row refused, none written (D-111).
	for (const { row, sent } of items) {
		scope.access?.allow(model, 'update', { record: row, data: sent })
	}
	if (items.length === 0) return []
	for (const { row, draft } of items) {
		await prepared(model, draft, caller, false)
		const record = recordOf(model, row)
		await runHook(model, 'beforeUpdate', { caller, record, data: draft })
		checkSizes(model, draft, operations)
	}
	const events: Event[] = items.map(({ row }) => ({
		model,
		operation: 'update',
		id: row.id,
		before: row,
	}))
	const writing = writingOf(scope, store, events)
	const changes: Change[] = []
	for (const group of grouped(model, items, operations)) {
		const [{ row, sent }] = group.items
		const plan = await updatePlan(
			scope,
			model,
			row.id,
			group.draft,
			sent,
			store,
			group.operations,
		)
		append(events, plan.events)
		await plan.check(writing)
		const ids = group.items.map((item) => item.row.id)
		const one = ids.length === 1
		changes.push(
			...(one
				? await plan.changes(writing)
				: spread(plan, { id: { in: ids } })),
		)
	}
	const ids = items.map((item) => item.row.id)
	const stored = { model: model.name, where: byIds(ids), orderBy }
	const read = at && { ...at.read, ...stored }
	// An `after*` hook may change the rows: they are read once it ran (D-88).
	const again = rereads(events)
	// A hook gets its row as stored: the write returns it (D-491).
	const seeds = again && ids.length <= mostRows
	const back = again ? seeds && stored : read
	const sent = writesSoFar()
	const ruled = rowChecks(scope.access)
	const checks = [...writing.checks, ...ruled.before]
	const written = await inRange(
		model,
		checkedWrite(store, checks, changes, back || undefined),
	)
	const stamp = seeds && sent !== undefined ? sent + 1 : undefined
	await ruled.verify(store)
	const seed = seeds && { rows: written, stamp }
	await settle(store, caller, events, commits, seed)
	if (at === undefined || read === undefined) return ids
	const { include, count } = at.read
	const stale = again && (include || count || changedSince(stamp, model))
	const result = stale ? await store.find(read) : written
	return shapedRows(context, store, result, at.shape)
}

/**
 * Updates the rows `where` selects: their ids, or with `at` the rows as it
 * shapes them, in `id` order. The rows come back even when a read rule
 * would hide them, as `update`'s does (D-86).
 */
async function updating(
	context: Context,
	store: Store,
	commits: Commit[],
	found: ReadonlyMap<string, unknown>,
	at?: Shaped,
): Promise<readonly unknown[]> {
	const { model, caller, scope } = context
	const draft = scalarData(context, found.get('data'))
	const operations = operationsOf(model, draft)
	const where: Filter = (await filtered(context, found, 'update')) ?? {}
	if (isEmpty(draft, operations)) {
		return untouchedRows(context, store, where, at)
	}
	// A relation read beside the UPDATE would see its rows as they were.
	const nests = at?.read.include !== undefined || at?.read.count !== undefined
	if (
		scope.access !== undefined ||
		updated(model) ||
		validates(model, operations) ||
		nests
	) {
		const data = { draft, operations }
		return lockedRows(context, store, commits, data, where, at)
	}
	// Nothing needs the stored rows: one UPDATE, which computes the numbers
	// and lists and returns the rows it changed (D-104).
	await prepared(model, draft, caller, false)
	const plan = await updatePlan(
		scope,
		model,
		'',
		draft,
		draft,
		store,
		operations,
	)
	// A count reads back the ids only (D-327).
	const read =
		at === undefined
			? { model: model.name, fields: ['id'] }
			: { model: model.name, ...at.read, orderBy }
	const write = { changes: spread(plan, where), read, before: true }
	const rows = await inRange(model, guarded(store.last(write), []))
	if (at === undefined) return rows.map((row) => row.id)
	return shapedRows(context, store, rows, at.shape)
}

export async function updateMany(
	context: Context,
	store: Store,
	commits: Commit[],
	args: unknown,
): Promise<{ readonly count: number }> {
	const found = given(args, context.model.name, ['where', 'data'], ['data'])
	const ids = await updating(context, store, commits, found)
	return { count: ids.length }
}

export async function updateManyAndReturn(
	context: Context,
	store: Store,
	commits: Commit[],
	args: unknown,
): Promise<readonly unknown[]> {
	const keys = ['where', 'data', ...oneKeys]
	const found = given(args, context.model.name, keys, ['data'])
	const at = await returned(context, found)
	return updating(context, store, commits, found, at)
}
