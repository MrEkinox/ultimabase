// Field builders (D-09, D-12); a field's `.with` takes the rules of
// field-rules.ts (D-44).
import type { Described, DeprecatedCheck } from './described.ts'
import type {
	Declared,
	FieldWith,
	Hidden,
	ManyValue,
	OpenWith,
	RelationValue,
} from './field-rules.ts'
import type {
	Count,
	CountOptions,
	Exists,
	ExistsOptions,
	ManyOptions,
	OneCheck,
	OneOptions,
} from './relation-options.ts'
import type { OneOf, OneOfKinds, OneOfOptions } from './one-of-types.ts'
import type { Caller } from './rules.ts'
import type { calendarDay, fieldType } from './symbols.ts'
import type { NoOptions, Virtual, VirtualOptions } from './virtual.ts'

export type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue }

/**
 * Standard Schema (standardschema.dev), the part the kernel reads. Its
 * specification asks for the interface to be copied, not imported.
 */
export interface StandardSchema<I = unknown, O = I> {
	readonly '~standard': {
		readonly version: 1
		readonly vendor: string
		readonly validate: (
			value: unknown,
		) => SchemaResult<O> | Promise<SchemaResult<O>>
		readonly types?: { readonly input: I; readonly output: O } | undefined
	}
}
type SchemaResult<O> =
	| { readonly value: O; readonly issues?: undefined }
	| { readonly issues: readonly { readonly message: string }[] }

/**
 * A field's `validate` (D-23): a Standard Schema, or a function that returns
 * the value to store and throws to refuse it.
 */
export type Validate<V> = StandardSchema<V, V> | ((value: V) => V | Promise<V>)

/** A default's function form: `undefined` gives no value (D-53). */
export type DefaultFunction<V> = (facts: {
	readonly caller: Caller
}) => V | undefined

/** What shapes a scalar field (D-08, D-23, D-52, D-53). */
export type ScalarOptions<V> = Described & {
	readonly optional?: boolean
	readonly unique?: boolean
	readonly default?: V | DefaultFunction<V>
	readonly validate?: Validate<V>
	/** The stored column's name, when the adapter's convention will not do (D-63). */
	readonly dbName?: string
}

/** What a calendar day's options carry in its type, filtered in order (D-150). */
export type Day = { readonly [calendarDay]: true }

/** A decimal's options: its digits are required (D-145). */
export type DecimalOptions = ScalarOptions<string> & {
	readonly precision: number
	readonly scale: number
}

/** A shared enum, which `defineEnum` returns frozen (D-150). */
export type Enum<E extends string = string> = {
	/** Its GraphQL enum's and its OpenAPI schema's name. */
	readonly name: string
	readonly values: readonly E[]
	readonly description: string | undefined
}

/** A field's options without `list` (D-120, D-127). */
export type SingleOptions<V> = ScalarOptions<V> & { readonly list?: false }

/** A string's options: `search` adds it to its model's document (D-148). */
export type StringOptions = SingleOptions<string> & {
	readonly search?: boolean
}

/** A string's options with `unique: 'insensitive'`, which ignores case (D-170). */
export type InsensitiveOptions = Omit<StringOptions, 'unique'> & {
	readonly unique: 'insensitive'
}

/** What shapes a list of strings, numbers or enum values (D-120, D-127). */
export type ListOptions<V> = Described & {
	readonly list: true
	readonly default?: readonly V[] | DefaultFunction<readonly V[]>
	readonly validate?: Validate<readonly V[]>
	/** The fewest and the most values it holds, after the hooks (D-281). */
	readonly size?: { readonly min?: number; readonly max?: number }
	readonly dbName?: string
}
// A list is `[]` when empty and may hold a value twice. The messages are
// objects, as OneCheck's.
type ListCheck<O> = (O extends { readonly optional: unknown }
	? {
			readonly optional: {
				readonly error: 'a list is [] when empty: it is never optional'
			}
		}
	: unknown) &
	(O extends { readonly unique: unknown }
		? { readonly unique: { readonly error: 'a list cannot be unique' } }
		: unknown) &
	(O extends { readonly search: unknown }
		? { readonly search: { readonly error: 'a list is not searched' } }
		: unknown)
type ListableCheck<O, V> = O extends { readonly list: true }
	? ListCheck<O> & ValidateCheck<O, readonly V[]>
	: ScalarCheck<O, V>
type Listable<V, O, T> = O extends { readonly list: true }
	? Field<readonly V[], O, never, T>
	: Field<V, O, never, T>

/** The types a Standard Schema declares, `never` without them. */
export type SchemaTypes<S> = S extends {
	readonly '~standard': { readonly types?: infer T }
}
	? NonNullable<T>
	: never
type IsAny<X> = 0 extends 1 & X ? true : false
/** Refuses a schema typed `any` or without types, under `validate`. */
export type AnyCheck<S> =
	SchemaTypes<S> extends { readonly input: infer I; readonly output: infer O }
		? IsAny<I> extends true
			? { readonly validate: 'the schema types its input as any' }
			: IsAny<O> extends true
				? { readonly validate: 'the schema types its output as any' }
				: unknown
		: { readonly validate: 'the schema declares no types' }
// A schema is checked on its line: its input must take every value of the
// field, which the covariant `types` alone would not refuse.
type ValidateCheck<O, V> = O extends {
	readonly validate: infer S extends StandardSchema
}
	? unknown extends AnyCheck<S>
		? SchemaTypes<S> extends { readonly input: infer I }
			? [V] extends [I]
				? unknown
				: {
						readonly validate: 'the schema must accept every value of the field'
					}
			: unknown
		: AnyCheck<S>
	: unknown
type ScalarCheck<O, V> = ValidateCheck<O, V> & DeprecatedCheck<O>

/** What shapes a `json` field (D-53): its schema gives its types. */
export type JsonOptions = Described & {
	readonly optional?: boolean
	// Any value; the function member types `caller`. JsonCheck checks it.
	readonly default?: DefaultFunction<unknown> | {} | null
	readonly validate?: StandardSchema | ((value: JsonValue) => unknown)
	readonly dbName?: string
}
/** What a `json` field stores and returns: the schema's output. */
type JsonOutput<O> = O extends { readonly validate: infer S }
	? S extends StandardSchema
		? SchemaTypes<S>['output']
		: S extends (value: JsonValue) => infer R
			? Awaited<R>
			: unknown
	: unknown
/** What a `json` field is written: the schema's input. */
type JsonInput<O> = O extends { readonly validate: infer S }
	? S extends StandardSchema
		? SchemaTypes<S>['input']
		: JsonValue
	: JsonValue
// Defaults are validated (D-67), so a default is the schema's input.
type JsonCheck<O> = (O extends {
	readonly validate: infer S extends StandardSchema
}
	? AnyCheck<S>
	: unknown) &
	(O extends { readonly default: infer D }
		? [D] extends [JsonInput<O> | DefaultFunction<JsonInput<O>>]
			? unknown
			: { readonly default: JsonInput<O> | DefaultFunction<JsonInput<O>> }
		: unknown)

/** An optional field may be written `null`. */
type Written<V, O> = O extends { readonly optional: true } ? V | null : V

/**
 * `V` is the stored value and `I` the written one, which differ when a
 * schema transforms (D-23). `P` names the plugin that provides the field
 * type (D-32); `T` is the types of the plugins the model uses, whose field
 * rules `.with` takes. Rules judge what the caller sent (D-67): they see `I`.
 * `J` marks a `json` field, which cannot be sorted (D-94); `S` is a plugin
 * field type's stored field, which a `beforeFind` filters (D-122).
 */
export interface Field<
	V,
	O,
	P extends string = never,
	T = never,
	I = V,
	J extends boolean = false,
	S = never,
> {
	readonly [fieldType]: {
		readonly kind: 'scalar'
		readonly value: V
		readonly input: I
		readonly options: O
		readonly plugin?: P
		readonly json: J
		readonly stored: S
	}
	/**
	 * `.with({ ... })` types `value` and `record.id`;
	 * `.with<{ status: 'draft' | 'published' }>` also types the record fields it
	 * declares, each with the model's exact type (D-44).
	 */
	// With a declared record, `.with<{ ... }>`; refused without one, so the
	// next signature applies.
	// Each form first without a read rule, which makes reads optional (D-44).
	with<R extends object>(
		rules: [keyof R] extends [never]
			? never
			: FieldWith<NoInfer<R>, Written<I, O>, T> & OpenWith,
	): Field<V, O, P, never, I, J, S> & Declared<R>
	with<R extends object>(
		rules: [keyof R] extends [never]
			? never
			: FieldWith<NoInfer<R>, Written<I, O>, T>,
	): Field<V, O, P, never, I, J, S> & Declared<R> & Hidden
	with(
		rules: FieldWith<never, Written<I, O>, T> & OpenWith,
	): Field<V, O, P, never, I, J, S>
	with(
		rules: FieldWith<never, Written<I, O>, T>,
	): Field<V, O, P, never, I, J, S> & Hidden
}

// `T` is the target's thunk, constrained to `object` only: its return type
// is read lazily, in queries and at registration, never while declaring.
export interface One<T, O, U = never> {
	readonly [fieldType]: {
		readonly kind: 'one'
		readonly target: T
		readonly options: O
	}
	with<R extends object = never>(
		rules: FieldWith<NoInfer<R>, RelationValue | null, U> & OpenWith,
	): One<T, O> & Declared<R>
	with<R extends object = never>(
		rules: FieldWith<NoInfer<R>, RelationValue | null, U>,
	): One<T, O> & Declared<R> & Hidden
}

export interface Many<T, O, U = never> {
	readonly [fieldType]: {
		readonly kind: 'many'
		readonly target: T
		readonly options: O
	}
	with<R extends object = never>(
		rules: FieldWith<NoInfer<R>, ManyValue, U> & OpenWith,
	): Many<T, O> & Declared<R>
	with<R extends object = never>(
		rules: FieldWith<NoInfer<R>, ManyValue, U>,
	): Many<T, O> & Declared<R> & Hidden
}

/**
 * The field builders, which only `defineModel`'s `fields` callback receives:
 * typed by the model's `use`, a field's `.with` takes those plugins' rules
 * (D-12, D-57).
 */
export interface FieldBuilders<T> {
	/**
	 * With `list: true`, a list of strings, `[]` when empty (D-120); with
	 * `search: true`, matched by its model's `_search` (D-148); with
	 * `unique: 'insensitive'`, unique regardless of case (D-170).
	 */
	readonly string: <
		const O extends StringOptions | InsensitiveOptions | ListOptions<string> =
			StringOptions,
	>(
		options?: O & NoInfer<ListableCheck<O, string>>,
	) => Listable<string, O, T>
	/**
	 * With `list: true`, a list of numbers, `[]` when empty (D-127); with
	 * `integer: true`, whole numbers from -2,147,483,648 to 2,147,483,647
	 * (D-132).
	 */
	readonly number: <
		const O extends (SingleOptions<number> | ListOptions<number>) & {
			readonly integer?: boolean
		} = SingleOptions<number>,
	>(
		options?: O & NoInfer<ListableCheck<O, number>>,
	) => Listable<number, O, T>
	/**
	 * Exact numbers of `precision` digits, `scale` of them after the point,
	 * read and written as strings at that scale: `'12.50'` (D-145).
	 */
	readonly decimal: <const O extends DecimalOptions>(
		options: O & NoInfer<ScalarCheck<O, string>>,
	) => Field<string, O, never, T>
	readonly boolean: <
		const O extends ScalarOptions<boolean> = ScalarOptions<boolean>,
	>(
		options?: O & NoInfer<ScalarCheck<O, boolean>>,
	) => Field<boolean, O, never, T>
	readonly dateTime: <
		const O extends ScalarOptions<Date> = ScalarOptions<Date>,
	>(
		options?: O & NoInfer<ScalarCheck<O, Date>>,
	) => Field<Date, O, never, T>
	/** A calendar day, the string `'2026-07-31'`, without a time zone (D-150). */
	readonly date: <
		const O extends ScalarOptions<string> = ScalarOptions<string>,
	>(
		options?: O & NoInfer<ScalarCheck<O, string>>,
	) => Field<string, O & Day, never, T>
	/**
	 * Without a schema, a `json` value is `unknown` and written as JSON; with
	 * one, it reads the schema's output and is written its input (D-53).
	 */
	readonly json: <const O extends JsonOptions = JsonOptions>(
		options?: O & NoInfer<JsonCheck<O> & DeprecatedCheck<O>>,
	) => Field<JsonOutput<O>, O, never, T, JsonInput<O>, true>
	/**
	 * With `list: true`, a list of its values, `[]` when empty (D-127); a
	 * `defineEnum` in place of its values is one type for each field (D-150),
	 * and `Object.values(Status)` of a TypeScript string enum types it `Status`.
	 */
	readonly enumOf: <
		const E extends string,
		const O extends SingleOptions<E> | ListOptions<E> = SingleOptions<E>,
	>(
		values: readonly E[] | Enum<E>,
		options?: O & NoInfer<ListableCheck<O, E>>,
	) => Listable<E, O, T>
	readonly one: <M extends object, const O extends OneOptions = OneOptions>(
		target: M,
		options?: O & NoInfer<OneCheck<O> & DeprecatedCheck<O>>,
	) => One<M, O, T>
	/** A `one` to a row of one of its kinds' models (D-247). */
	readonly oneOf: <
		const M extends OneOfKinds,
		const O extends OneOfOptions = OneOfOptions,
	>(
		targets: M,
		options?: O & NoInfer<OneCheck<O> & DeprecatedCheck<O>>,
	) => OneOf<M, O, T>
	readonly many: <M extends object, const O extends ManyOptions = ManyOptions>(
		target: M,
		options: O,
	) => Many<M, O, T>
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
	 * Computed on read by the model's `.with({ virtuals })` (D-151): a
	 * Standard Schema, or a model or a type behind an arrow, `() => [Image]`.
	 */
	readonly virtual: <
		const O extends object,
		const X extends VirtualOptions = NoOptions,
	>(
		output: O,
		options?: X,
	) => Virtual<O, X>
}
