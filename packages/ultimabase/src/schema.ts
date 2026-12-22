// The schema `start` resolves from the application's models: each relation
// gets the other side it names or is named by, and the side that stores its
// key (D-37, D-54, D-64, D-237, D-248).
import type { Schema, SchemaField, SchemaModel } from './adapter.ts'
import { targetsOf } from './app-user.ts'
import type {
	Codec,
	FieldDefinition,
	FieldOptions,
	ModelDefinition,
	PluginCode,
	PluginUse,
} from './definition.ts'
import type { Digits } from './decimal.ts'
import type { Enum } from './fields.ts'
import { modelDefinitions } from './definition.ts'
import { Refused } from './errors.ts'
import type { Linked } from './pairing.ts'
import { namedOf, pairsOf } from './pairing.ts'
import { installedUses } from './plugin-use.ts'
import type { OneOfInfo } from './one-of-schema.ts'
import { facing, onDeleteOf, oneOfOf } from './one-of-schema.ts'
import { oneSidedOf } from './one-sided.ts'
import { checkOneViews, oneViewField } from './one-views.ts'
import type { ViewKind } from './relations.ts'
import { checkRelations, isFiltered, viewField } from './relations.ts'
import { checkCounts } from './count-view.ts'
import { checkIndexes, checkSearch } from './schema-indexes.ts'
import { listSizeOf, sizeOf } from './sizes.ts'
import type { VirtualInfo } from './schema-virtuals.ts'
import { virtualsOf } from './schema-virtuals.ts'
import { checkWithin, withinManyOf, withinOf } from './within-schema.ts'
import { issueOf } from './write-data.ts'

/**
 * A field as the kernel reads it: its schema, its builder's options, a
 * plugin field type's codec (D-122) and its shared enum (D-150).
 */
export type FieldInfo = SchemaField & {
	readonly options: FieldOptions
	readonly codec?: Codec
	readonly enum?: Enum
}

export type ModelInfo = {
	readonly name: string
	readonly definition: ModelDefinition
	readonly fields: ReadonlyMap<string, FieldInfo>
	/** The unique targets (D-52): `id`, unique fields, unique indexes. */
	readonly uniques: readonly (readonly string[])[]
	/** The plugins of its `use`, in the order of `plugins` (D-29). */
	readonly plugins: readonly PluginUse[]
	/** The plugin whose own model it is, if one (D-110). */
	readonly owner: string | undefined
	/** Whether a plugin of its `use` makes it the user model (D-189). */
	readonly users: boolean
	/** Its fields computed on read, which the adapter never sees (D-151). */
	readonly virtuals: ReadonlyMap<string, VirtualInfo>
	/** Its `oneOf` fields, each stored as a hidden `one` per kind (D-247). */
	readonly oneOfs: ReadonlyMap<string, OneOfInfo>
}

export type Resolved = {
	readonly schema: Schema
	readonly models: ReadonlyMap<string, ModelInfo>
	/** The model each `defineModel` value stands for. */
	readonly byValue: ReadonlyMap<object, ModelInfo>
}

function fail(message: string): never {
	throw new Refused(message)
}

function relationField(link: Linked, inverse: Linked | undefined): FieldInfo {
	const { field } = link
	const optional = field.options['optional'] === true
	const where = `${link.model}.${link.name}`
	if (field.kind === 'many') {
		if (inverse === undefined) throw new Error('A many has its other side.')
		const join = inverse.field.kind === 'many'
		sizeOf(where, field.options, join)
		return {
			kind: 'many',
			name: link.name,
			target: link.target,
			inverse: inverse.name,
			join,
			...withinManyOf(where, field.options, inverse),
			options: field.options,
		}
	}
	// The side of a one-to-one that names the other stores no key (D-237).
	const stored = namedOf(link) === undefined
	const theirs = inverse && `${inverse.model}.${inverse.name}`
	if (!stored && field.options['onDelete'] !== undefined) {
		fail(`${where}: onDelete belongs on ${theirs}, which stores the key.`)
	}
	const dbName = field.options['dbName']
	return {
		kind: 'one',
		name: link.name,
		target: link.target,
		...(stored || inverse === undefined
			? { stored: true, ...(inverse ? { inverse: inverse.name } : {}) }
			: { stored: false, inverse: inverse.name }),
		unique: stored && inverse?.field.kind === 'one',
		optional,
		onDelete: onDeleteOf(where, field.options, optional),
		...(typeof dbName === 'string' ? { dbName } : {}),
		...withinOf(where, field.options, stored, theirs),
		options: field.options,
	}
}

/** A decimal's precision and scale, which its builder checked (D-145). */
const digitsOf = (options: FieldOptions): Digits => ({
	precision: Number(options['precision']),
	scale: Number(options['scale']),
})

function scalarField(
	model: string,
	name: string,
	field: FieldDefinition,
): FieldInfo {
	if (field.kind !== 'scalar') throw new Error('Expected a scalar field.')
	const dbName = field.options['dbName']
	const size = listSizeOf(`${model}.${name}`, field.options)
	// A field type's default is a value code sees, never a column's; its
	// stored field's fills the rows stored before it (D-122, D-152).
	const fixed: unknown =
		field.codec === undefined ? field.options['default'] : field.codec.filled
	const scalar: FieldInfo & { readonly kind: 'scalar' } = {
		kind: 'scalar',
		name,
		type: field.type,
		...(field.values === undefined ? {} : { values: field.values }),
		list: field.options['list'] === true,
		...(size === undefined ? {} : { size }),
		...(field.type === 'number' && field.options['integer'] === true
			? { integer: true }
			: {}),
		...(field.type === 'decimal' ? digitsOf(field.options) : {}),
		optional: field.options['optional'] === true,
		unique: field.options['unique'] === true,
		...(field.options['search'] === true ? { search: true } : {}),
		...(typeof dbName === 'string' ? { dbName } : {}),
		// `null` is no value: a create without one stores none either.
		...(fixed === undefined || fixed === null || typeof fixed === 'function'
			? {}
			: { default: fixed }),
		options: field.options,
		...(field.codec === undefined ? {} : { codec: field.codec }),
		...(field.enum === undefined ? {} : { enum: field.enum }),
	}
	const { codec, default: value } = scalar
	const issue =
		codec === undefined && value !== undefined
			? issueOf(value, scalar)
			: undefined
	if (issue === undefined) return scalar
	throw new Refused(`${model}.${name}: its default is refused. ${issue}`)
}

/** A string unique regardless of case (D-170). */
const insensitive = (field: FieldInfo): boolean =>
	field.kind === 'scalar' && field.options['unique'] === 'insensitive'

/** A field as the adapter reads it, without the builder's options. */
function schemaField(model: ModelInfo, field: FieldInfo): SchemaField {
	const { options: _options, codec: _codec, enum: _enum, ...schema } = field
	if (schema.kind !== 'many' || !isFiltered(model, field.name)) return schema
	return { ...schema, filtered: true }
}

/** What a `many` view reads: its rows, or a value of them (D-246, D-438, D-440). */
function viewKind(field: FieldDefinition): ViewKind {
	if (field.kind === 'exists' || field.kind === 'count') return field.kind
	return field.kind === 'aggregate' ? (field.operation ?? 'many') : 'many'
}

const whose = (owner: string | undefined): string =>
	owner === undefined ? 'models lists' : `${owner}.models lists`

/** The models, the application's then each plugin's, by name (D-110). */
function definitionsOf(
	values: readonly unknown[],
	plugins: readonly PluginCode[],
): {
	readonly definitions: ReadonlyMap<string, ModelDefinition>
	readonly names: ReadonlyMap<object, string>
	readonly owners: ReadonlyMap<string, string | undefined>
} {
	const definitions = new Map<string, ModelDefinition>()
	const names = new Map<object, string>()
	const owners = new Map<string, string | undefined>()
	const lists: [string | undefined, readonly unknown[]][] = [
		[undefined, values],
		...plugins.map((code): [string, readonly unknown[]] => [
			code.name,
			code.models,
		]),
	]
	for (const [owner, list] of lists) {
		for (const value of list) {
			const definition =
				typeof value === 'object' && value !== null
					? modelDefinitions.get(value)
					: undefined
			if (
				definition === undefined ||
				typeof value !== 'object' ||
				value === null
			) {
				throw new Refused(
					`${whose(owner)} a value that defineModel did not return.`,
				)
			}
			const { name } = definition
			if (owners.has(name)) {
				const other = owners.get(name)
				throw new Refused(
					owner === other
						? `${whose(owner)} two models named ${name}.`
						: `${whose(owner)} a model named ${name}, as ${whose(other)}; name a plugin's models after it.`,
				)
			}
			definitions.set(name, definition)
			names.set(value, name)
			owners.set(name, owner)
		}
	}
	return { definitions, names, owners }
}

const linkOf = (list: readonly Linked[], model: string, name: string) =>
	list.find((each) => each.model === model && each.name === name)

/** Resolves the application's models, or stops startup with a message. */
export function resolve(
	values: readonly unknown[],
	plugins: readonly PluginCode[] = [],
): Resolved {
	const { definitions, names, owners } = definitionsOf(values, plugins)
	const targets = targetsOf(definitions, names, owners)
	const links: Linked[] = []
	const views: Linked[] = []
	const oneOfs = new Map<string, Map<string, OneOfInfo>>()
	for (const [model, definition] of definitions) {
		const targetOf = (name: string, thunk: () => unknown): string =>
			targets(model, name, thunk())
		const mine = new Map<string, OneOfInfo>()
		oneOfs.set(model, mine)
		const taken = new Set(definition.fields.keys())
		for (const [name, field] of definition.fields) {
			if (field.kind === 'scalar' || field.kind === 'virtual') continue
			if (field.kind === 'oneOf') {
				const { info, ones } = oneOfOf(
					model,
					name,
					field,
					taken,
					(kind, thunk) => targetOf(`${name}.${kind}`, thunk),
				)
				mine.set(name, info)
				links.push(...ones)
				continue
			}
			const target = targetOf(name, field.target)
			// A view reads the link of another relation (D-151, D-240, D-246).
			const from = field.options['from']
			if (
				field.kind !== 'one' &&
				field.kind !== 'many' &&
				typeof from !== 'string'
			) {
				throw new Refused(
					`${model}.${name}: ${field.kind === 'exists' ? 'an exists' : field.kind === 'count' ? 'a count' : 'an aggregate'} names its many with from.`,
				)
			}
			const link = { model, name, field, target }
			;(typeof from === 'string' ? views : links).push(link)
		}
	}
	// A target's many names a oneOf's kind (D-247); one declared alone, a
	// hidden many of its target (D-248).
	const valueOf = new Map([...names].map(([value, name]) => [name, value]))
	const sided = oneSidedOf(
		links.map((link) => facing(link, oneOfs)),
		(model, name) => definitions.get(model)?.fields.has(name) === true,
		(model) => valueOf.get(model),
	)
	links.splice(0, links.length, ...sided.links)
	const inverses = pairsOf(links)
	const relationOf = (model: string, name: string): FieldInfo | undefined => {
		const link = linkOf(links, model, name)
		return link && relationField(link, inverses.get(link))
	}
	const fieldOf = (model: string, name: string, field: FieldDefinition) => {
		const view = linkOf(views, model, name)
		if (view === undefined) {
			return relationOf(model, name) ?? scalarField(model, name, field)
		}
		const from = String(field.options['from'])
		const read = { model, name, target: view.target, options: field.options }
		const source = linkOf(views, model, from) ? 'view' : relationOf(model, from)
		return field.kind === 'one'
			? oneViewField(read, from, source)
			: viewField(read, from, source, viewKind(field))
	}
	const models = new Map<string, ModelInfo>()
	const byValue = new Map<object, ModelInfo>()
	const schemaModels: SchemaModel[] = []
	for (const [model, definition] of definitions) {
		const fields = new Map<string, FieldInfo>()
		for (const [name, field] of definition.fields) {
			// A virtual is no field of the adapter's (D-151).
			if (field.kind === 'virtual') continue
			if (field.kind === 'oneOf') {
				const info = oneOfs.get(model)?.get(name)
				for (const [kind, hidden] of info?.kinds ?? []) {
					const one = relationOf(model, hidden.field)
					if (one?.kind !== 'one' || info === undefined) continue
					const of = { field: name, kind, optional: info.optional }
					fields.set(hidden.field, { ...one, of })
				}
				continue
			}
			const plugin = field.kind === 'scalar' ? field.codec?.plugin : undefined
			if (plugin !== undefined && !plugins.some((p) => p.name === plugin)) {
				fail(
					`${model}.${name} is a ${plugin} field, and ${plugin} is not in plugins.`,
				)
			}
			fields.set(name, fieldOf(model, name, field))
		}
		for (const link of sided.hidden.filter((each) => each.model === model)) {
			const many = relationOf(model, link.name)
			if (many?.kind === 'many')
				fields.set(link.name, { ...many, hidden: true })
		}
		const indexes = checkIndexes(model, fields, definition.indexes)
		const uniques: (readonly string[])[] = [['id']]
		for (const field of fields.values()) {
			if (field.kind === 'scalar' && (field.unique || insensitive(field))) {
				uniques.push([field.name])
			}
		}
		// A partial index targets with its filter's values (D-215, D-454).
		for (const index of indexes) {
			if (index.unique && index.where === undefined) uniques.push(index.fields)
		}
		const uses = installedUses(definition, plugins)
		const info: ModelInfo = {
			name: model,
			definition,
			fields,
			uniques,
			plugins: uses,
			owner: owners.get(model),
			users: uses.some((use) => use.code.userModel),
			virtuals: virtualsOf(model, definition, fields, names),
			oneOfs: oneOfs.get(model) ?? new Map(),
		}
		checkSearch(info)
		checkRelations(info)
		models.set(model, info)
		schemaModels.push({
			name: model,
			...(definition.dbName === undefined ? {} : { dbName: definition.dbName }),
			fields: [...fields.values()].map((field) => schemaField(info, field)),
			indexes: [
				...indexes,
				// A field's own comes as its index (D-170).
				...[...fields.values()].filter(insensitive).map((field) => ({
					fields: [field.name],
					unique: true,
					contains: false,
					mode: 'insensitive' as const,
				})),
			],
		})
	}
	checkWithin(models)
	checkOneViews(models, schemaModels)
	checkCounts(models)
	const users = [...models.values()].filter((info) => info.users)
	if (users.length > 1) {
		fail(
			`${users.map((info) => info.name).join(' and ')} each use a plugin of the user model; one model does.`,
		)
	}
	for (const [value, name] of names) {
		const info = models.get(name)
		if (info !== undefined) byValue.set(value, info)
	}
	return { schema: { models: schemaModels }, models, byValue }
}
