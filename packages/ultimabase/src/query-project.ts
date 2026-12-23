// A row as a query returns it (D-149): the fields of its shape, its
// relations below, its virtuals as the read computed them (D-151), without
// the fields the caller's read rules hide (D-44).
import type { Shape } from './query-args.ts'
import { folded } from './one-of-read.ts'
import { concealed } from './one-sided.ts'
import { isCount } from './count-view.ts'
import { isObject } from './query-where.ts'

/** What a row needs beside its columns to be shown. */
export type Shown = {
	/** The names of the shape's `ruled` the read rules hide (D-44). */
	readonly unseen: ReadonlySet<string>
	/** The values of the virtuals the caller sees, as the read computed them. */
	readonly values: Map<string, unknown>
}

/** Each shape's rows, for the shapes with a read rule or a virtual. */
export type Reading = ReadonlyMap<Shape, ReadonlyMap<object, Shown>>

/** Whether a shape's own rows are shown through a `Reading`. */
export const reads = (shape: Shape): boolean =>
	shape.ruled.length > 0 || shape.virtuals.size > 0

/** A row as the query returns it, through the shape, without hidden fields. */
export function project(row: unknown, shape: Shape, reading: Reading): unknown {
	if (Array.isArray(row)) {
		return row.map((item: unknown) => project(item, shape, reading))
	}
	if (!isObject(row)) return null
	const shown = reading.get(shape)?.get(row)
	if (shown === undefined && reads(shape)) {
		throw new Error(`A row of ${shape.model.name} skipped its read rules.`)
	}
	const unseen = shown?.unseen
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
				: project(rows, nested, reading)
	}
	for (const [name, kinds] of shape.oneOfs) {
		const info = shape.model.oneOfs.get(name)
		if (unseen?.has(name) || info === undefined) continue
		result[name] = folded(info, kinds, row, (field, target) => {
			const nested = shape.relations.get(field)
			return nested && project(target, nested, reading)
		})
	}
	for (const name of shape.virtuals.keys()) {
		if (shown?.values.has(name)) result[name] = shown.values.get(name) ?? null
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
