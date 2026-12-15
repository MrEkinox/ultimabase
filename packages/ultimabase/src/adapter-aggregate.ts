// The adapter contract's counts and aggregates (D-143, D-146, D-421).
import type { Filter, Sort, Step } from './adapter.ts'

/** The rows `where` selects, which a count or an aggregate reads. */
type Selected = { readonly model: string; readonly where?: Filter }

/** With `distinct`, counts the keys, `null` one of them (D-421). */
export type CountRead = Selected & { readonly distinct?: readonly GroupKey[] }

/**
 * One aggregate: `count` without a field counts the rows (D-143); `first`
 * and `last` read the first and last row in `within`'s order (D-449).
 */
export type Aggregate = {
	readonly operation: 'count' | 'sum' | 'avg' | 'min' | 'max' | 'first' | 'last'
	/** A scalar field, neither a list nor `json`. */
	readonly field?: string
}

/**
 * A group's key: a field, or the `id` of the row `through` reaches (D-146);
 * a date or an instant at the start of its `unit`, an instant's in
 * `timeZone` (D-448).
 */
export type GroupKey = {
	readonly field: string
	readonly through?: readonly Step[]
	readonly truncate?: {
		readonly unit: 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year'
		readonly timeZone?: string
	}
}

/**
 * Aggregates of the rows `where` selects, one value each, in order: a count
 * is a number, the others `null` without a value (D-143). With `by`, of each
 * group of rows with the same keys; an absent row gives `null` (D-146).
 */
export type AggregateRead = Selected & {
	readonly aggregates: readonly Aggregate[]
	readonly by?: readonly GroupKey[]
	/** A position, `orderBy`'s `at` or a `having` key (D-149): keys, then aggregates. */
	readonly having?: Filter
	readonly orderBy?: readonly ({ readonly at: number } & Sort)[]
	/** The rows' order inside a group, then `id` ascending, for `first` and `last`. */
	readonly within?: { readonly field: string } & Sort
	readonly skip?: number
	readonly take?: number
}

/** A `many` view's aggregate of a field of its target (D-440). */
export type ViewAggregate = {
	readonly operation: 'sum' | 'avg' | 'min' | 'max'
	readonly field: string
}
