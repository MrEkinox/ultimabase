// A scalar's and a list's filter operators (D-20, D-140, D-149): a decimal
// (D-145) or a day (D-150) is a string compared in order, without `contains`.
// A view read as a value: its value, filter and sort (D-246, D-438, D-440).
import type { JsonValue } from './fields.ts'
import type { IsOrdered } from './query-aggregate.ts'
import type { SortOrder } from './query-group.ts'
import type { StoredValue, SystemFields, TargetFields } from './record.ts'
import type { fieldType } from './symbols.ts'

export type ScalarFilter<V, Ordered = false> = {
	readonly equals?: V | null | undefined
	readonly not?: V | null | undefined
	readonly in?: readonly V[] | undefined
	readonly notIn?: readonly V[] | undefined
} & ([V, Ordered] extends [number | Date, unknown] | [unknown, true]
	? {
			readonly lt?: V | undefined
			readonly lte?: V | undefined
			readonly gt?: V | undefined
			readonly gte?: V | undefined
		}
	: [V] extends [string]
		? {
				readonly contains?: string | undefined
				readonly startsWith?: string | undefined
				readonly endsWith?: string | undefined
			} & (string extends V
				? { readonly mode?: 'insensitive' | undefined }
				: unknown)
		: unknown)

/** A list has no shorthand; `NOT` gives the opposite (D-120, D-127, D-149). */
export type ListFilter<E> = {
	readonly has?: E | undefined
	readonly hasSome?: readonly E[] | undefined
	readonly hasEvery?: readonly E[] | undefined
	readonly isEmpty?: boolean | undefined
}

/**
 * A json field's filter at a path into its value (D-149): the operands are
 * any JSON, whatever the field's schema, and the path is not checked.
 */
export type JsonPathFilter = {
	readonly path: readonly string[]
	readonly equals?: JsonValue | undefined
	readonly not?: JsonValue | undefined
	readonly lt?: number | string | undefined
	readonly lte?: number | string | undefined
	readonly gt?: number | string | undefined
	readonly gte?: number | string | undefined
	readonly stringContains?: string | undefined
	readonly stringStartsWith?: string | undefined
	readonly stringEndsWith?: string | undefined
	readonly mode?: 'insensitive' | undefined
	readonly arrayContains?: JsonValue | undefined
	readonly arrayStartsWith?: JsonValue | undefined
	readonly arrayEndsWith?: JsonValue | undefined
}

/** A count's filter: a number, never `null` (D-438). */
export type CountFilter = {
	readonly [K in keyof ScalarFilter<number>]?: Exclude<
		ScalarFilter<number>[K],
		null
	>
}

/** The kinds of the views read as a value. */
export type ViewKind = 'exists' | 'count' | 'aggregate'

type Aggregation<X> = X extends {
	readonly [fieldType]: {
		readonly kind: 'aggregate'
		readonly target: infer T
		readonly options: { readonly field: infer N }
		readonly operation: infer P
	}
}
	? { readonly field: Field<TargetFields<T>, N>; readonly operation: P }
	: never

// The aggregated field; a system field has no options (D-22).
type Field<F, N> = N extends keyof SystemFields
	? { readonly [fieldType]: { readonly options: object } }
	: N extends keyof F
		? F[N]
		: never

type Value<F, N> = N extends keyof SystemFields
	? SystemFields[N]
	: N extends keyof F
		? NonNullable<StoredValue<F[N]>>
		: never

/** An aggregate's value, `null` aside: an average's a number, else its field's. */
type AggregateValue<X> = X extends {
	readonly [fieldType]: {
		readonly target: infer T
		readonly options: { readonly field: infer N }
		readonly operation: infer P
	}
}
	? P extends 'avg'
		? number
		: Value<TargetFields<T>, N>
	: never

/** What a view read as a value filters on: an exists' boolean, a count's number. */
export type ViewFilter<X> = X extends {
	readonly [fieldType]: { readonly kind: infer K }
}
	? K extends 'exists'
		? boolean
		: K extends 'count'
			? number | CountFilter
			: | AggregateValue<X>
				| null
				| ScalarFilter<
						AggregateValue<X>,
						Aggregation<X>['operation'] extends 'avg'
							? false
							: IsOrdered<Aggregation<X>['field']>
				  >
	: never

/** What a view read as a value reads (D-246, D-438, D-440). */
export type ViewValue<X> = X extends {
	readonly [fieldType]: { readonly kind: infer K }
}
	? K extends 'exists'
		? boolean
		: K extends 'count'
			? number
			: AggregateValue<X> | null
	: never

/** The views read as a value: exists, count, aggregate (D-456). */
export type ValueViewKeys<F> = {
	[K in keyof F]: F[K] extends {
		readonly [fieldType]: { readonly kind: 'exists' | 'count' | 'aggregate' }
	}
		? K
		: never
}[keyof F]

/**
 * How a `many` sorts, by its count (D-134), and a view read as a value, by
 * its value: an aggregate's `null`s where `nulls` says (D-440).
 */
export type ViewSort<X> = X extends {
	readonly [fieldType]: { readonly kind: 'many' }
}
	? { readonly _count: 'asc' | 'desc' }
	: SortOrder<ViewValue<X>>
