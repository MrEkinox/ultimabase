// A row as a query returns it (D-149): the fields of its shape, its
// relations below, its virtuals as the read computed them (D-151), without
// the fields the caller's read rules hide (D-44).
import type { Shape } from './query-args.ts'
import type { ModelInfo } from './schema.ts'
import { folded } from './one-of-read.ts'
import { concealed } from './one-sided.ts'
import { isCount } from './count-view.ts'
import { isObject } from './query-where.ts'

/** The fields of a row its field read rules hide (D-44). */
export type Hidden = (
	model: ModelInfo,
	row: { readonly [field: string]: unknown },
	fields: Iterable<string>,
) => ReadonlySet<string>

/** The values of each row's virtuals, as a read computed them (D-151). */
export type Computed = WeakMap<object, Map<string, unknown>>

const nothing: ReadonlySet<string> = new Set()

/** The virtuals of `shape` a field read rule hides, its own or a need's. */
export function unseenVirtuals(
	shape: Shape,
	row: { readonly [field: string]: unknown },
	hidden: Hidden | undefined,
): ReadonlySet<string> {
	if (hidden === undefined) return nothing
	const names: string[] = []
	for (const { info } of shape.virtuals.values()) {
		names.push(info.name, ...info.needs)
	}
	const unseen = hidden(shape.model, row, names)
	if (unseen.size === 0) return nothing
	const hiding = new Set<string>()
	for (const { info } of shape.virtuals.values()) {
		if ([info.name, ...info.needs].some((name) => unseen.has(name))) {
			hiding.add(info.name)
		}
	}
	return hiding
}

/** A row as the query returns it, through the shape, without hidden fields. */
export function project(
	row: unknown,
	shape: Shape,
	hidden?: Hidden,
	computed?: Computed,
): unknown {
	if (Array.isArray(row)) {
		return row.map((item: unknown) => project(item, shape, hidden, computed))
	}
	if (!isObject(row)) return null
	const names = [
		...shape.fields,
		...shape.relations.keys(),
		...shape.oneOfs.keys(),
		...shape.counts,
	]
	const unseen = hidden?.(shape.model, row, names)
	const result: { [field: string]: unknown } = {}
	for (const field of shape.fields) {
		if (!unseen?.has(field)) result[field] = row[field] ?? null
	}
	for (const [name, nested] of shape.relations) {
		if (unseen?.has(name)) continue
		// An exists reads its one row's id as whether it keeps one (D-246).
		const field = shape.model.fields.get(name)
		if (concealed(field)) continue
		const rows = row[name]
		result[name] =
			field?.kind === 'many' && field.exists
				? Array.isArray(rows) && rows.length > 0
				: project(rows, nested, hidden, computed)
	}
	for (const [name, shown] of shape.oneOfs) {
		const info = shape.model.oneOfs.get(name)
		if (unseen?.has(name) || info === undefined) continue
		result[name] = folded(info, shown, row, (field, target) => {
			const nested = shape.relations.get(field)
			return nested && project(target, nested, hidden, computed)
		})
	}
	const values = computed?.get(row)
	const unseenVirtual =
		shape.virtuals.size > 0 ? unseenVirtuals(shape, row, hidden) : nothing
	for (const name of shape.virtuals.keys()) {
		if (!unseenVirtual.has(name)) result[name] = values?.get(name) ?? null
	}
	if (shape.counts.length > 0) {
		const counts: { readonly [name: string]: unknown } = isObject(row['_count'])
			? row['_count']
			: {}
		// A count reads as a number, `_count` the relations (D-438).
		const [tallies, relations] = partition(shape.counts, (name) =>
			isCount(shape.model.fields.get(name)),
		)
		const seen = (name: string) => !unseen?.has(name)
		// An aggregate is `null` without a row (D-440).
		for (const name of tallies.filter(seen)) {
			const field = shape.model.fields.get(name)
			const none = field?.kind === 'many' && field.aggregate ? null : 0
			result[name] = counts[name] ?? none
		}
		if (relations.length > 0) {
			result['_count'] = Object.fromEntries(
				relations.filter(seen).map((name) => [name, counts[name] ?? 0]),
			)
		}
	}
	return result
}

const partition = (
	names: readonly string[],
	test: (name: string) => boolean,
): [string[], string[]] => [
	names.filter(test),
	names.filter((name) => !test(name)),
]
