// `aggregate`'s arguments and result (D-143): the result has the keys the
// arguments ask for, each field typed; `_first` and `_last` require
// `orderWithin` (D-449).
import type { SortedKeys, Where } from './query.ts'
import type { SortOrder } from './query-group.ts'
import type { StoredRecord, StoredValue, SystemFields } from './record.ts'
import type { calendarDay, fieldType } from './symbols.ts'

/** A model's scalars that an aggregate takes: no list, json or plugin field. */
export type Aggregated<F> = SortedKeys<F> | keyof SystemFields
export type ValueOf<F, K> = K extends keyof SystemFields
	? SystemFields[K]
	: K extends keyof F
		? NonNullable<StoredValue<F[K]>>
		: never
/** The fields whose values are `V`. */
export type KeysWith<F, V> = {
	[K in Aggregated<F>]: ValueOf<F, K> extends V ? K : never
}[Aggregated<F>]
/** Whether `X` is a decimal field (D-145), filtered and summed as a string. */
export type IsDecimal<X> = X extends {
	readonly [fieldType]: { readonly options: { readonly precision: number } }
}
	? true
	: false
/** Whether `X` is a day, a `'YYYY-MM-DD'` string (D-150). */
type IsDay<X> = X extends {
	readonly [fieldType]: { readonly options: { readonly [calendarDay]: true } }
}
	? true
	: false
/** Whether `X` is a string compared in order: a decimal or a day (D-150). */
export type IsOrdered<X> = IsDecimal<X> extends true ? true : IsDay<X>
/** The day fields (D-150). */
export type DayKeys<F> = {
	[K in Aggregated<F>]: K extends keyof F
		? IsDay<F[K]> extends true
			? K
			: never
		: never
}[Aggregated<F>]
export type DecimalKeys<F> = {
	[K in Aggregated<F>]: K extends keyof F
		? IsDecimal<F[K]> extends true
			? K
			: never
		: never
}[Aggregated<F>]
export type Summed<F> = KeysWith<F, number> | DecimalKeys<F>
type Fields<K extends PropertyKey> = { readonly [P in K]?: true | undefined }

export type AggregateArgs<F> = {
	readonly where?: Where<F> | undefined
	readonly _count?:
		| true
		| ({ readonly _all?: true | undefined } & Fields<Aggregated<F>>)
		| undefined
	readonly _sum?: Fields<Summed<F>> | undefined
	readonly _avg?: Fields<Summed<F>> | undefined
	readonly _min?: Fields<KeysWith<F, number | string | Date>> | undefined
	readonly _max?: Fields<KeysWith<F, number | string | Date>> | undefined
	readonly _first?: Fields<Aggregated<F>> | undefined
	readonly _last?: Fields<Aggregated<F>> | undefined
	readonly orderWithin?: OrderWithin<F> | undefined
}

/** The rows' order for `_first` and `_last`: one field (D-449). */
type OrderWithin<F> = {
	readonly [K in Aggregated<F>]?:
		| SortOrder<K extends keyof StoredRecord<F> ? StoredRecord<F>[K] : never>
		| undefined
}
/** `orderWithin`, which a result with `_first` or `_last` requires. */
export type Within<F, A> = A extends
	{ readonly _first: object } | { readonly _last: object }
	? { readonly orderWithin: OrderWithin<F> }
	: unknown

type Asked<S> = {
	[K in keyof S]: S[K] extends true ? K : never
}[keyof S]
/**
 * One value per field `S` names: `null` when no row has one. An average is
 * a number, a sum a number or a decimal's string, a minimum, a maximum, a
 * first or a last the field's value.
 */
type Values<F, S, As extends 'sum' | 'avg' | 'value'> = {
	readonly [K in Asked<S>]:
		| (As extends 'avg'
				? number
				: As extends 'sum'
					? K extends DecimalKeys<F>
						? string
						: number
					: ValueOf<F, K>)
		| null
}

/** What `aggregate` returns for the arguments `A`. */
export type Aggregates<F, A> = (A extends { readonly _count: infer C }
	? C extends true
		? { readonly _count: number }
		: C extends object
			? { readonly _count: { readonly [K in Asked<C>]: number } }
			: unknown
	: unknown) &
	(A extends { readonly _sum: infer S extends object }
		? { readonly _sum: Values<F, S, 'sum'> }
		: unknown) &
	(A extends { readonly _avg: infer S extends object }
		? { readonly _avg: Values<F, S, 'avg'> }
		: unknown) &
	(A extends { readonly _min: infer S extends object }
		? { readonly _min: Values<F, S, 'value'> }
		: unknown) &
	(A extends { readonly _max: infer S extends object }
		? { readonly _max: Values<F, S, 'value'> }
		: unknown) &
	(A extends { readonly _first: infer S extends object }
		? { readonly _first: Values<F, S, 'value'> }
		: unknown) &
	(A extends { readonly _last: infer S extends object }
		? { readonly _last: Values<F, S, 'value'> }
		: unknown)
