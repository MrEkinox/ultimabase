// A relation's options (D-37, D-54, D-151, D-220, D-236, D-237, D-240,
// D-242, D-246, D-248), and the views read as a value (D-246, D-438, D-440).
import type { Described } from './described.ts'
import type { Hidden } from './field-rules.ts'
import type { DefaultFunction } from './fields.ts'
import type { fieldType } from './symbols.ts'
import type { VirtualWith } from './virtual.ts'

/** What shapes a `one` relation (D-37, D-54), or a `one` view (D-240). */
export type OneOptions = Described & (StoredOne | OneView)

type OneView = {
	/**
	 * A view: read-only, the one row of this one-to-many `many` of the model
	 * that its filter keeps (D-240).
	 */
	readonly from: string
	readonly optional?: undefined
	readonly default?: undefined
	readonly onDelete?: undefined
	readonly inverse?: undefined
	readonly dbName?: undefined
	readonly within?: undefined
	/** A value view's option: a view returns rows (D-359, D-440). */
	readonly readRule?: undefined
}

type StoredOne = {
	readonly from?: undefined
	readonly optional?: boolean
	/** The target's id (D-53). */
	readonly default?:
		{ readonly id: string } | DefaultFunction<{ readonly id: string }>
	readonly onDelete?: 'cascade' | 'restrict' | 'setNull'
	/**
	 * The target's `one` on the other side of a one-to-one; this side then
	 * stores no key. Without it, this side stores the key, and its target has
	 * no field back unless one of the target's relations names it (D-237).
	 */
	readonly inverse?: string
	readonly dbName?: string
	/**
	 * Its target shares a parent with the row (D-220): with `'project'`, the
	 * target's `project` is the row's; with `{ campaign: 'id' }`, the
	 * target's `campaign` is the row itself.
	 */
	readonly within?: string | { readonly [field: string]: string }
}
// `setNull` empties the relation, which only an optional one may be (D-54).
// The message is an object: a literal would empty the whole options type.
export type OneCheck<O> = O extends { readonly optional: true }
	? unknown
	: O extends { readonly onDelete: 'setNull' }
		? {
				readonly onDelete: {
					readonly error: 'setNull needs an optional relation'
				}
			}
		: unknown

export type ManyOptions = Described &
	(
		| {
				/**
				 * The target's relation on the other side (D-237), or `false`
				 * for a many-to-many the target declares no side of (D-248).
				 */
				readonly inverse: string | false
				readonly from?: undefined
				/**
				 * Facing a `many`, every row it links has the row's `project`
				 * with `'project'` (D-236).
				 */
				readonly within?: string
				/**
				 * Facing a `one`, the fewest and the most rows each parent holds
				 * at the end of a transaction that touches it (D-242).
				 */
				readonly size?: { readonly min?: number; readonly max?: number }
		  }
		| {
				/**
				 * A view: read-only, on the link of this other `many` of the
				 * model, its rows those its filter keeps (D-151).
				 */
				readonly from: string
				readonly inverse?: undefined
				readonly size?: undefined
				/** A value view's option: a view returns rows (D-359, D-440). */
				readonly readRule?: undefined
		  }
	)

/**
 * What shapes an `exists` view (D-246): `from` names this other `many` of
 * the model, whose rows its filter keeps.
 */
export type ExistsOptions = Described & {
	readonly from: string
	/**
	 * `false` counts the rows the caller cannot read too: only the boolean
	 * says they exist, and `beforeFind` still narrows (D-359).
	 */
	readonly readRule?: false
}

/** Whether its view keeps a row of the target, `T` (D-246). */
export interface Exists<T, O> {
	readonly [fieldType]: {
		readonly kind: 'exists'
		readonly target: T
		readonly options: O
	}
	/** A read rule, which hides it from the rows it refuses (D-44). */
	with(rules: VirtualWith): Exists<T, O> & Hidden
}

/**
 * What shapes a `count` view (D-438): `from` names this other `many` of the
 * model, whose rows its filter keeps; `distinct`, the target's fields whose
 * different values it counts in place of the rows.
 */
export type CountOptions = Described & {
	readonly from: string
	readonly distinct?: readonly [string, ...string[]]
	/** `false` counts the rows the caller cannot read too (D-440). */
	readonly readRule?: false
}

/** How many rows of the target, `T`, its view keeps (D-438). */
export interface Count<T, O> {
	readonly [fieldType]: {
		readonly kind: 'count'
		readonly target: T
		readonly options: O
	}
	/** A read rule, which hides it from the rows it refuses (D-44). */
	with(rules: VirtualWith): Count<T, O> & Hidden
}

/**
 * What shapes an aggregate view (D-440): `from` names this other `many` of
 * the model, whose rows its filter keeps; `field`, the target's field it
 * aggregates.
 */
export type AggregateOptions = Described & {
	readonly from: string
	readonly field: string
	/** `false` aggregates the rows the caller cannot read too (D-440). */
	readonly readRule?: false
}

/** An aggregate view's operation (D-440). */
export type Operation = 'max' | 'min' | 'sum' | 'avg'

/** The `P` of a field of the rows of the target, `T`, its view keeps (D-440). */
export interface Aggregated<T, O, P extends Operation> {
	readonly [fieldType]: {
		readonly kind: 'aggregate'
		readonly target: T
		readonly options: O
		readonly operation: P
	}
	/** A read rule, which hides it from the rows it refuses (D-44). */
	with(rules: VirtualWith): Aggregated<T, O, P> & Hidden
}

type AggregateBuilder<P extends Operation> = <
	M extends object,
	const O extends AggregateOptions,
>(
	target: M,
	options: O,
) => Aggregated<M, O, P>

/** The builders of the views read as a value (D-246, D-438, D-440). */
export interface ViewBuilders {
	/**
	 * `true` when the filter of its `.with({ relations })` keeps a row of the
	 * `many` its `from` names, else `false` (D-246).
	 */
	readonly exists: <M extends object, const O extends ExistsOptions>(
		target: M,
		options: O,
	) => Exists<M, O>
	/**
	 * How many rows of the `many` its `from` names the filter of its
	 * `.with({ relations })` keeps; with `distinct`, how many keys (D-438).
	 */
	readonly count: <M extends object, const O extends CountOptions>(
		target: M,
		options: O,
	) => Count<M, O>
	/**
	 * The largest `field` of the rows of the `many` its `from` names that the
	 * filter of its `.with({ relations })` keeps, `null` without one (D-440).
	 */
	readonly max: AggregateBuilder<'max'>
	/** The smallest `field` of the rows its view keeps, as `max` (D-440). */
	readonly min: AggregateBuilder<'min'>
	/** The total of `field` of the rows its view keeps, as `max` (D-440). */
	readonly sum: AggregateBuilder<'sum'>
	/** The average of `field` of the rows its view keeps, as `max` (D-440). */
	readonly avg: AggregateBuilder<'avg'>
}
