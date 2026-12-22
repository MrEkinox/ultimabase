// How `memory()` aggregates (D-143), as PostgreSQL: a `null` is skipped, and
// a sum, an average, a minimum or a maximum of no value is `null`.
// A decimal's sum is exact, at its field's scale, its average that sum's
// number divided (D-145). Groups are kept by `having` as rows by a `where`
// (D-149), and sorted as a read's rows (D-146); a first or a last value is
// its row's in the order `within` gives, then `id` (D-449).
import type {
	Aggregate,
	AggregateRead,
	Filter,
	GroupKey,
	Read,
	SchemaField,
} from './adapter.ts'
import { decimalOf, sumDecimals, unitsOf } from './decimal.ts'
import type { Truth } from './memory-conditions.ts'
import { and, isFilters, not, or, scalar } from './memory-conditions.ts'
import type { Reader, StoredRow } from './memory-read.ts'
import { compareKeys, compareValues, copy, sortable } from './memory-values.ts'
import { truncated } from './truncate.ts'

type Within = AggregateRead['within']

function of(
	values: readonly unknown[],
	operation: Aggregate['operation'],
	field: SchemaField | undefined,
): unknown {
	if (operation === 'count') return values.length
	const [head, ...rest] = values
	if (head === undefined) return null
	if (operation === 'min' || operation === 'max') {
		const sign = operation === 'min' ? 1 : -1
		const order = (a: unknown, b: unknown) =>
			compareValues(sortable(a, field), sortable(b, field))
		const found = rest.reduce(
			(best, item) => (sign * order(item, best) < 0 ? item : best),
			head,
		)
		return copy(found)
	}
	if (field?.kind === 'scalar' && field.type === 'decimal') {
		const scale = field.scale ?? 0
		const sum = sumDecimals(values.map(String), scale)
		if (operation === 'sum') return sum
		// Divided exactly to 20 more digits: two roundings lose the last one.
		const units = unitsOf(sum, scale + 20) / BigInt(values.length)
		return Number(decimalOf(units, scale + 20))
	}
	const sum = values.reduce((total: number, item) => total + Number(item), 0)
	return operation === 'sum' ? sum : sum / values.length
}

/** `rows` in `within`'s order, then `id` ascending (D-449). */
function ordered(
	rows: readonly StoredRow[],
	within: NonNullable<Within>,
	fieldOf: (name: string) => SchemaField | undefined,
): StoredRow[] {
	const by = fieldOf(within.field)
	const id = fieldOf('id')
	const order = [within, { direction: 'asc' } as const]
	const keys = (row: StoredRow) => [
		sortable(row[within.field] ?? null, by),
		sortable(row['id'], id),
	]
	return rows.toSorted((a, b) => compareKeys(keys(a), keys(b), order))
}

/** One value per aggregate of `rows`, in order. */
function aggregated(
	rows: readonly StoredRow[],
	aggregates: readonly Aggregate[],
	fieldOf: (name: string) => SchemaField | undefined,
	within?: Within,
): unknown[] {
	let sorted: StoredRow[] | undefined
	return aggregates.map(({ operation, field }) => {
		if (field === undefined) return rows.length
		if (operation === 'first' || operation === 'last') {
			sorted ??= ordered(
				rows,
				within ?? { field: 'id', direction: 'asc' },
				fieldOf,
			)
			const row = operation === 'first' ? sorted[0] : sorted.at(-1)
			return row === undefined ? null : copy(row[field] ?? null)
		}
		const values = rows.map((row) => row[field] ?? null)
		return of(
			values.filter((item) => item !== null),
			operation,
			fieldOf(field),
		)
	})
}

/** The values of a row's keys, a key through a relation its target's. */
export function keysOf(
	reader: Reader,
	model: string,
	row: StoredRow,
	by: readonly GroupKey[],
): unknown[] {
	return by.map(({ field, through, truncate }) => {
		const reached = reader.reach(model, row, through)
		const value = copy(reached?.row[field] ?? null)
		return truncate === undefined ? value : truncated(value, truncate)
	})
}

/** A count sorts by its number as it is. */
const asIs = (value: unknown): unknown => value

/** What a count or an aggregate view reads: its rows, keys or aggregate. */
type Counted = {
	readonly count: Filter
	readonly distinct: readonly GroupKey[] | undefined
	readonly aggregate: Aggregate | undefined
}

/**
 * The rows of `many` relation `name` of `row` that `count` selects, or with
 * `distinct` their keys, `null` one of them (D-438), or their aggregate
 * (D-440); with how the value sorts.
 */
export function tallied(
	reader: Reader,
	model: string,
	row: StoredRow,
	name: string,
	{ count, distinct: keyed, aggregate }: Counted,
): { value: unknown; sorted: (value: unknown) => unknown } {
	const field = reader.field(model, name)
	if (field === undefined || field.kind === 'scalar') {
		return { value: 0, sorted: asIs }
	}
	const rows = reader
		.related(model, field, row)
		.filter((other) => reader.matches(field.target, other, count) === true)
	if (aggregate !== undefined) {
		const fieldOf = (key: string) => reader.field(field.target, key)
		const [value] = aggregated(rows, [aggregate], fieldOf)
		const by = fieldOf(aggregate.field ?? '')
		return { value, sorted: (item) => sortable(item, by) }
	}
	if (keyed === undefined) return { value: rows.length, sorted: asIs }
	const keys = rows.map((other) =>
		JSON.stringify(keysOf(reader, field.target, other, keyed)),
	)
	return { value: new Set(keys).size, sorted: asIs }
}

/** Of the rows with the same keys, the first in `read`'s order (D-147). */
export function distinct(
	reader: Reader,
	read: Read,
	rows: StoredRow[],
): StoredRow[] {
	const { where, orderBy } = read
	const sorted = reader.select(read.model, rows, {
		...(where && { where }),
		...(orderBy && { orderBy }),
	})
	const seen = new Set<string>()
	return sorted.filter((row) => {
		const id = JSON.stringify(
			keysOf(reader, read.model, row, read.distinct ?? []),
		)
		if (seen.has(id)) return false
		seen.add(id)
		return true
	})
}

/** Whether a group's values pass `having`, whose keys are positions (D-149). */
function held(
	filter: Filter,
	values: readonly unknown[],
	fields: readonly (SchemaField | undefined)[],
): Truth {
	const truths: Truth[] = []
	for (const [key, part] of Object.entries(filter)) {
		if (part === undefined) continue
		if (!isFilters(part)) {
			const at = Number(key)
			const sorted = (value: unknown) => sortable(value, fields[at])
			truths.push(scalar(values[at] ?? null, part, sorted))
			continue
		}
		const inner = part.map((each) => held(each, values, fields))
		if (key === 'AND') truths.push(and(inner))
		else if (key === 'OR') truths.push(or(inner))
		else truths.push(and(inner.map((truth) => not(truth))))
	}
	return and(truths)
}

/** Each group of `rows`: its keys' values, then its aggregates', in order. */
export function grouped(
	reader: Reader,
	read: AggregateRead,
	rows: readonly StoredRow[],
): unknown[][] {
	const by = read.by ?? []
	const fieldOf = (name: string) => reader.field(read.model, name)
	const groups = new Map<string, { keys: unknown[]; rows: StoredRow[] }>()
	if (by.length === 0) groups.set('[]', { keys: [], rows: [] })
	for (const row of rows) {
		const keys = keysOf(reader, read.model, row, by)
		const id = JSON.stringify(keys)
		const group = groups.get(id) ?? { keys, rows: [] }
		group.rows.push(row)
		groups.set(id, group)
	}
	const lists = [...groups.values()].map((group) => [
		...group.keys,
		...aggregated(group.rows, read.aggregates, fieldOf, read.within),
	])
	// A key through a relation is an id; a decimal sorts by value (D-145).
	const fields = [
		...by.map(({ field, through }) => (through ? undefined : field)),
		...read.aggregates.map(({ operation, field }) =>
			operation === 'count' ? undefined : field,
		),
	].map((name) => (name === undefined ? undefined : fieldOf(name)))
	const { having } = read
	const kept =
		having === undefined
			? lists
			: lists.filter((list) => held(having, list, fields) === true)
	const order = read.orderBy ?? []
	const sorted = (list: readonly unknown[]) =>
		order.map(({ at }) => sortable(list[at], fields[at]))
	kept.sort((a, b) => compareKeys(sorted(a), sorted(b), order))
	const skip = read.skip ?? 0
	return kept.slice(
		skip,
		read.take === undefined ? undefined : skip + read.take,
	)
}
