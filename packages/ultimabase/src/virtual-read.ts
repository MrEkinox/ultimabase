// Virtual fields on read (D-151): each one's input validated once per node
// of the shape, its `run` or `runMany` called as the caller for the rows
// that show it, and a model's rows re-read by id for their relations.
import { AsyncLocalStorage } from 'node:async_hooks'
import { PublicError } from './errors.ts'
import type { Shape, VirtualRead } from './query-args.ts'
import { restrict } from './query-args.ts'
import type { Context } from './query-context.ts'
import type { Reading, Shown } from './query-project.ts'
import { project, reads } from './query-project.ts'
import { isObject, modelOf, normalizeWhere } from './query-where.ts'
import { outsideCommands } from './plugin-code.ts'
import { planned } from './scope.ts'
import type { Store } from './transaction.ts'
import { checked } from './validation.ts'
import { virtualRun } from './recorder.ts'
import { traced, virtuals } from './traced.ts'

type Row = { readonly [field: string]: unknown }

/** The queries the `run` calls of one virtual send, for the N+1 warning. */
const sent = new AsyncLocalStorage<{ count: number }>()
const warned = new WeakSet<object>()
const nothing: ReadonlySet<string> = new Set()

/** Counts a query toward the `run` calls that send it. */
export function counted(): void {
	const calls = sent.getStore()
	if (calls !== undefined) calls.count += 1
}

const rowsOf = (value: unknown): Row[] =>
	(Array.isArray(value) ? value : [value]).filter(isObject)

/** Whether `project` shows a row at or below `shape` through a `Reading`. */
const needed = (shape: Shape): boolean =>
	reads(shape) || [...shape.relations.values()].some(needed)

/**
 * What the read rules hide of `rows` and of their relations' rows, and the
 * virtuals the caller sees of them.
 */
export async function readingOf(
	context: Context,
	store: Store,
	rows: readonly unknown[],
	shape: Shape,
	reading: Map<Shape, Map<object, Shown>> = new Map(),
): Promise<Reading> {
	if (!needed(shape)) return reading
	const found = rows.flatMap(rowsOf)
	for (const [name, nested] of shape.relations) {
		const below = found.flatMap((row) => rowsOf(row[name]))
		await readingOf(context, store, below, nested, reading)
	}
	if (!reads(shape)) return reading
	const { access } = context.scope
	const hidden = access?.hiding(shape.model, shape.ruled)
	const keys = await keysOf(store, shape, found)
	const whole = (row: Row): Row => {
		const stored = keys.get(row['id'])
		return stored === undefined ? row : { ...row, ...stored }
	}
	const shown = reading.get(shape) ?? new Map<object, Shown>()
	reading.set(shape, shown)
	const known = found.map((row) => {
		const full = whole(row)
		const unseen: ReadonlySet<string> =
			shape.ruled.length > 0 && hidden !== undefined ? hidden(full) : nothing
		const values = new Map<string, unknown>()
		shown.set(row, { unseen, values })
		return { full, unseen, values }
	})
	for (const read of shape.virtuals.values()) {
		const { name, needs } = read.info
		const seen = known.filter(
			({ unseen }) => ![name, ...needs].some((each) => unseen.has(each)),
		)
		if (seen.length === 0) continue
		const message = () => ({
			model: read.info.model,
			field: name,
			rows: seen.length,
		})
		const records = seen.map(({ full }) => full)
		const values = await traced(virtuals, message, () =>
			valuesOf(context, store, read, records, reading),
		)
		seen.forEach((row, index) => row.values.set(name, values[index]))
	}
	return reading
}

/**
 * The stored keys the shape needs of the rows whose included relation is
 * `null`, which a row the caller cannot read also is (D-109), in one query.
 */
async function keysOf(
	store: Store,
	shape: Shape,
	rows: readonly Row[],
): Promise<ReadonlyMap<unknown, Row>> {
	const { model, keys } = shape
	const ids = rows
		.filter((row) =>
			keys.some((key) => !key.some((name) => isObject(row[name]))),
		)
		.map((row) => row['id'])
	if (ids.length === 0) return new Map()
	const found = await store.find({
		model: model.name,
		where: { id: { in: ids } },
		fields: ['id', ...keys.flat()],
	})
	return new Map(found.map((row) => [row['id'], row]))
}

/** The value of `read` for each row, in order. */
async function valuesOf(
	context: Context,
	store: Store,
	read: VirtualRead,
	rows: readonly Row[],
	reading: Map<Shape, Map<object, Shown>>,
): Promise<readonly unknown[]> {
	const { info, path } = read
	const where = `${info.model}.${info.name}`
	let input: unknown
	if (info.input !== undefined) {
		const prefix = path === '' ? [] : path.split('.')
		const result = await checked(info.input, read.input, prefix, where)
		if ('issues' in result) {
			throw new PublicError('VALIDATION_FAILED', 'Invalid input.', {
				details: { issues: result.issues },
			})
		}
		input = result.value
	}
	const { caller } = context
	const model = modelOf(context.models, info.model)
	// A needed `one` is its key, even when the query includes it (D-184); a
	// needed view its value, as the read shows it (D-456).
	const valueOf = (row: Row, need: string): unknown => {
		const value = row[need] ?? null
		const field = model.fields.get(need)
		if (field?.kind === 'one')
			return isObject(value) ? { id: value['id'] } : null
		if (field?.kind !== 'many') return value
		if (field.exists === true) return Array.isArray(value) && value.length > 0
		const counts = isObject(row['_count']) ? row['_count'] : {}
		return counts[need] ?? null
	}
	const records = rows.map((row) =>
		Object.freeze(
			Object.fromEntries(info.needs.map((need) => [need, valueOf(row, need)])),
		),
	)
	let values: readonly unknown[]
	if (info.many) {
		// Its queries are its own, not those of a `run` around it.
		const result: unknown = await sent.exit(async () =>
			virtualRun(async () =>
				outsideCommands(async () =>
					info.run(Object.freeze({ caller, input, records })),
				),
			),
		)
		if (!Array.isArray(result) || result.length !== records.length) {
			throw new TypeError(
				`${where}: runMany returns one value per record, ${records.length} here.`,
			)
		}
		values = result
	} else {
		const calls = { count: 0 }
		values = await sent.run(calls, async () =>
			virtualRun(async () =>
				outsideCommands(async () =>
					Promise.all(
						records.map(async (record) =>
							info.run(Object.freeze({ caller, input, record })),
						),
					),
				),
			),
		)
		perRow(context, read, records.length, calls.count)
	}
	return info.output.kind === 'model'
		? rereadRows(context, store, read, values, reading)
		: values
}

/** Warns once per field, outside production, of a `run` querying per row. */
function perRow(
	context: Context,
	read: VirtualRead,
	rows: number,
	queries: number,
): void {
	const { info } = read
	if (rows < 2 || queries < rows || warned.has(info)) return
	if (process.env['NODE_ENV'] === 'production') return
	warned.add(info)
	context.app.logger.warn(
		{ model: info.model, field: info.name },
		`${info.model}.${info.name}: run queried the database once per row; use runMany.`,
	)
}

/**
 * The rows `run` returned, shaped: their scalars as returned, their
 * relations and counts re-read by id as the caller, in one query.
 */
async function rereadRows(
	context: Context,
	store: Store,
	read: VirtualRead,
	values: readonly unknown[],
	reading: Map<Shape, Map<object, Shown>>,
): Promise<readonly unknown[]> {
	const { info, plan } = read
	const { output } = info
	if (plan === undefined || output.kind !== 'model') return values
	const list = output.form === 'list'
	const items = values.flatMap(rowsOf)
	for (const item of items) {
		if (typeof item['id'] !== 'string') {
			throw new TypeError(
				`${info.model}.${info.name} returned a ${output.name} without its id.`,
			)
		}
	}
	const { shape } = plan
	const target = shape.model
	const found = new Map<unknown, Row>()
	if (shape.relations.size > 0 || shape.counts.length > 0) {
		const { models, scope } = context
		const ids = [...new Set(items.map((item) => item['id']))]
		const readable = await planned(scope, () => scope.readable(target.name))
		const byIds = normalizeWhere(models, target, { id: { in: ids } }, 'where')
		const rows = await store.find({
			model: target.name,
			...restrict({ ...plan.read, where: byIds }, readable),
		})
		for (const row of rows) found.set(row['id'], row)
	}
	const copies = new Map<object, Row>()
	for (const item of items) {
		const row = found.get(item['id'])
		const copy: { [field: string]: unknown } = { ...item }
		// A row the caller cannot read has no relations (D-109).
		for (const name of shape.relations.keys()) {
			const empty = target.fields.get(name)?.kind === 'many' ? [] : null
			copy[name] = row === undefined ? empty : row[name]
		}
		if (shape.counts.length > 0) copy['_count'] = row?.['_count']
		copies.set(item, copy)
	}
	const below = [...copies.values()]
	await readingOf(context, store, below, shape, reading)
	const shaped = (item: unknown): unknown => {
		const copy = isObject(item) ? copies.get(item) : undefined
		return copy === undefined ? null : project(copy, shape, reading)
	}
	return values.map((value) =>
		list && Array.isArray(value) ? value.map(shaped) : shaped(value),
	)
}
