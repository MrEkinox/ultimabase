// `defineModel` (D-07, D-12): the fields its callback and its plugins build,
// recorded for `start`, and the model value whose methods run the queries
// (D-18), its plugins' commands (D-89) and the application's (D-217).
import {
	fieldBuilders,
	modelDefinitions,
	nameOf,
	nullable,
	paginated,
	withOnce,
} from './definition.ts'
import type { FieldDefinition, ModelDefinition } from './definition.ts'
import { describedBy } from './described.ts'
import { query } from './engine.ts'
import type { Operation } from './engine.ts'
import { addFields, modelMethods, usedBy } from './plugin-use.ts'
import type { PluginCommand } from './plugin-use.ts'
import type { FieldBuilders } from './fields.ts'
import type { FieldShape, Model, RecordCheck } from './model.ts'
import type {
	IndexCheck,
	IndexShape,
	UniqueIndexFields,
} from './model-indexes.ts'
import type { ForModel, ModelUse, PluginTypes } from './plugin.ts'
import { Refused } from './errors.ts'
import { knownKeys } from './known-keys.ts'
import { paginate } from './page.ts'
import { isObject } from './query-where.ts'

// The intersection of the used plugins' commands; `unknown` without any.
type CommandFn<U, F> =
	U extends ModelUse<string, infer T>
		? T extends { readonly commands: object }
			? (value: ForModel<T, F>['commands']) => void
			: never
		: never
type Commands<U, F> = [CommandFn<U, F>] extends [never]
	? unknown
	: CommandFn<U, F> extends (value: infer I) => void
		? I
		: unknown

/** Each used plugin's key of `.with`, typed by the model's fields. */
type WithKeys<U, F> = {
	readonly [
		V in U as V extends ModelUse<infer P, infer T>
			? T extends { readonly with: object | false }
				? P
				: never
			: never
	]?: V extends ModelUse<
		string,
		infer T extends { readonly with: object | false }
	>
		? ForModel<T, F>['with']
		: never
}

/** The types of the plugins in a model's `use`. */
type UsedTypes<U> = U extends ModelUse<string, infer T> ? T : never

// The fields the used plugins add, merged with the model's own.
type AddFn<U> =
	U extends ModelUse<string, infer T>
		? T extends { readonly addedFields: infer A }
			? (value: A) => void
			: never
		: never
type Added<U> = [AddFn<U>] extends [never]
	? unknown
	: AddFn<U> extends (value: infer I) => void
		? I
		: unknown
type AllFields<F, U> = [Added<U>] extends [unknown]
	? unknown extends Added<U>
		? F
		: F & Added<U>
	: F & Added<U>

/** A model's fields, as `fields` returns them. */
export type FieldShapes = { readonly [field: string]: FieldShape }

/** The `fields` callback: its builders know the plugins of `use` (D-12, D-57). */
export type ModelFields<
	F,
	U extends readonly ModelUse<string, PluginTypes>[],
> = (
	fields: FieldBuilders<UsedTypes<U[number]>>,
) => F & NoInfer<RecordCheck<F, AllFields<F, U[number]>>>

/**
 * The model a declaration with these fields and plugins builds; a plugin's
 * `define<Kind>` returns it with its own entry in `U` (D-13).
 */
export type ModelOf<
	N extends string,
	F,
	U extends readonly ModelUse<string, PluginTypes>[],
	X extends readonly IndexShape[] = [],
> = Model<
	N,
	AllFields<F, U[number]>,
	U[number]['plugin'],
	WithKeys<U[number], AllFields<F, U[number]>>,
	UniqueIndexFields<X>
> &
	Commands<U[number], AllFields<F, U[number]>>

/**
 * Each entry's options, checked against the model's fields: a plugin's
 * `options` may name them through `this['fields']`, `password({ signUp })`
 * (D-411). TypeScript first checks the call before reading `fields`, while
 * `F` is still any field name: the check waits for the real fields.
 */
type UseCheck<U extends readonly unknown[], F> = string extends keyof F
	? unknown
	: // A shared array is no tuple (D-24): its entries are not checked.
		number extends U['length']
		? unknown
		: {
				readonly [I in keyof U]: U[I] extends { readonly options: object }
					? U[I] extends ModelUse<string, infer T>
						? ForModel<T, F> extends { readonly options: infer O }
							? { readonly options: O }
							: unknown
						: unknown
					: unknown
			}

/** `use`, whose entries' options are checked against the model's fields (D-411). */
export type ModelUses<
	U extends readonly ModelUse<string, PluginTypes>[],
	F,
	Checked extends readonly ModelUse<string, PluginTypes>[] = U,
> = U & NoInfer<UseCheck<U, AllFields<F, Checked[number]>>>

/** `indexes`, whose fields are checked against the model's (D-52). */
export type ModelIndexes<
	X,
	F,
	U extends readonly ModelUse<string, PluginTypes>[],
> = X & NoInfer<IndexCheck<X, AllFields<F, U[number]>>>

export function defineModel<
	const N extends string,
	const F extends FieldShapes,
	const U extends readonly ModelUse<string, PluginTypes>[] = [],
	const X extends readonly IndexShape[] = [],
>(definition: {
	readonly name: N
	/** What the model means, which the transports show (D-150). */
	readonly description?: string
	/** The stored table's or collection's name (D-63). */
	readonly dbName?: string
	readonly use?: ModelUses<U, F>
	/** The only form (D-12). */
	readonly fields: ModelFields<F, U>
	readonly indexes?: ModelIndexes<X, F, U>
}): ModelOf<N, F, U, X> {
	const name = nameOf(definition.name, 'defineModel')
	knownKeys(name, definition, modelKeys, 'access, hooks and plugin options')
	const model = createModel({
		name: definition.name,
		description: definition.description,
		dbName: definition.dbName,
		use: definition.use ?? [],
		fields: definition.fields,
		indexes: definition.indexes ?? [],
	})
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- createModel builds the value ModelOf describes; the types follow the definition.
	return model as unknown as ModelOf<N, F, U, X>
}

const modelKeys = ['name', 'description', 'dbName', 'use', 'fields', 'indexes']

const operations: readonly Operation[] = [
	'findMany',
	'findFirst',
	'findUnique',
	'findFirstOrThrow',
	'findUniqueOrThrow',
	'count',
	'exists',
	'aggregate',
	'groupBy',
	'create',
	'update',
	'upsert',
	'delete',
	'updateMany',
	'createMany',
	'updateManyAndReturn',
	'createManyAndReturn',
	'deleteMany',
]

function createModel(definition: {
	readonly name: unknown
	readonly description: unknown
	readonly dbName: unknown
	readonly use: readonly unknown[]
	readonly fields: Function
	readonly indexes: readonly IndexShape[]
}): object {
	const { dbName } = definition
	const name = nameOf(definition.name, 'defineModel')
	if (dbName !== undefined && typeof dbName !== 'string') {
		throw new Refused(`${name}: dbName must be a string.`)
	}
	const description = describedBy(definition.description, name)
	const built: unknown = Reflect.apply(definition.fields, undefined, [
		fieldBuilders,
	])
	const fields = new Map<string, FieldDefinition>()
	addFields(name, built, fields, new Map())
	const queries = queriesOf(name)
	const { uses, commands, indexes } = usedBy(
		name,
		definition.use,
		fields,
		queries,
	)
	const record: ModelDefinition = {
		name,
		description,
		dbName,
		fields,
		indexes: [
			...definition.indexes.map((index) => ({
				fields: [...index.fields],
				...(index.unique === undefined ? {} : { unique: index.unique }),
				...(index.contains === undefined ? {} : { contains: index.contains }),
				...(index.mode === undefined ? {} : { mode: index.mode }),
				...(index.where === undefined ? {} : { where: index.where }),
			})),
			// A plugin's, checked with the model's at startup (D-122).
			...indexes,
		],
		uses,
		queries,
		rules: undefined,
	}
	const members: { [key: string]: unknown } = { ...queries }
	for (const [command, { value }] of commands) members[command] = value
	const shared = { record, queries, commands, added: false }
	return modelValue(shared, members)
}

/** The operations of the model named `name`, which run its queries. */
export function queriesOf(name: string): object {
	const queries: { [operation: string]: unknown } = {}
	for (const operation of operations) {
		queries[operation] = async (args?: unknown, options?: unknown) =>
			query(name, operation, args, options)
	}
	return Object.freeze(queries)
}

/** What a model's values share: `.commands` adds to them once. */
type Built = {
	readonly record: ModelDefinition
	readonly queries: object
	readonly commands: ReadonlyMap<string, PluginCommand>
	added: boolean
}

/** A frozen value of the model, whose methods return it. */
function modelValue(built: Built, members: object): object {
	const { name } = built.record
	const model: { [key: string]: unknown } = { name, ...members }
	model['with'] = withOnce(name, built.record, () => frozen)
	model['nullable'] = (): object =>
		nullable({ kind: 'model', value: frozen, name })
	model['paginated'] = (): object => paginated(frozen, name)
	model['paginate'] = (args?: unknown, options?: unknown): object =>
		paginate(name, args, options)
	model['commands'] = (build: unknown): object => {
		if (built.added) {
			throw new Refused(`${name} takes its commands in one \`.commands\`.`)
		}
		if (typeof build !== 'function') {
			throw new Refused(`${name}.commands takes a function.`)
		}
		const given = Object.freeze({ queries: built.queries })
		const added: unknown = Reflect.apply(build, undefined, [given])
		const all = { ...members, ...commandsOf(name, added, built) }
		built.added = true
		return modelValue(built, all)
	}
	const frozen = Object.freeze(model)
	modelDefinitions.set(frozen, built.record)
	return frozen
}

/** The application's commands `build` returned, each a function (D-217). */
function commandsOf(name: string, added: unknown, built: Built): object {
	const refused = new Refused(
		`${name}.commands returns an object of functions.`,
	)
	if (!isObject(added)) throw refused
	for (const [command, value] of Object.entries(added)) {
		if (typeof value !== 'function') throw refused
		const path = `${name}.${command}`
		if (
			modelMethods.includes(command) ||
			Object.hasOwn(built.queries, command)
		) {
			throw new Refused(
				`${path}: the application adds a command named after a model method.`,
			)
		}
		const plugin = built.commands.get(command)?.plugin
		if (plugin !== undefined) {
			throw new Refused(
				`${path}: ${plugin} and the application both add this command.`,
			)
		}
	}
	return added
}
