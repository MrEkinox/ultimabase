// A schema's GraphQL types, from its standard JSON Schema export (D-45,
// D-109): what a function takes and returns as data, and a json field
// (D-125). A schema given an id is one shared type, or a scalar with
// `scalar: true` (D-190); any other object or enum is named from its path.
import type { Node } from '@ultimabase/http/internal'
import { isNode, jsonSchemaOf } from '@ultimabase/http/internal'
import type {
	GraphQLEnumType,
	GraphQLFieldConfigArgumentMap,
	GraphQLNullableInputType,
	GraphQLNullableOutputType,
	GraphQLNullableType,
	GraphQLScalarType,
} from 'graphql'
import {
	GraphQLBoolean,
	GraphQLFloat,
	GraphQLID,
	GraphQLInputObjectType,
	GraphQLInt,
	GraphQLList,
	GraphQLNonNull,
	GraphQLObjectType,
	GraphQLString,
} from 'graphql'
import type { Side } from './json-schema.ts'
import { defsOf, shapeOf, takesNull } from './json-schema.ts'
import { upper } from './names.ts'
import type { Context } from './registry.ts'
import { DateScalar, DateTime, JSONScalar } from './scalars.ts'
import type { DataTypes } from './data-types.ts'
import { nulls } from './nulls.ts'
import { Refused } from 'ultimabase'

const reserved = new Set(['true', 'false', 'null'])
const named = (value: string): boolean =>
	/^[_A-Za-z][_0-9A-Za-z]*$/.test(value) && !value.startsWith('__')
const isName = (value: unknown): value is string =>
	typeof value === 'string' && named(value)
const isValue = (value: unknown): value is string =>
	isName(value) && !reserved.has(value)
/** A node's description, as `.describe()` writes it (D-150). */
const describedBy = (node: Node): string | undefined => {
	const { description } = node
	return typeof description === 'string' ? description : undefined
}

/** Where a node is: who a message names, a type's name, and the path. */
export type Path = {
	readonly owner: string
	readonly name: string
	/** `Input` under a shared input type: `AddressInput`, `AddressGeoInput`. */
	readonly suffix: string
	readonly at: string
}

/** Stops startup on a name GraphQL refuses. */
export function checkName(name: string, where: string): string {
	if (named(name)) return name
	throw new Refused(`${where}: ${name} is not a GraphQL name.`)
}

type Leaf = GraphQLScalarType | GraphQLEnumType
export type Typed<T> = { readonly type: T; readonly nullable: boolean }

/** How one side builds its types, and the JSON Schema's shared ones. */
export interface Scope<T extends GraphQLNullableType> {
	readonly side: Side
	/** A json field's: `JSON` where a function's would stop startup (D-125). */
	readonly lenient: boolean
	readonly defs: Node
	readonly types: DataTypes
	readonly leaf: (type: Leaf) => T
	readonly list: (of: Typed<T>) => T
	readonly object: (node: Node, properties: Node, path: Path) => T
}

const union = (path: Path): Error =>
	new Refused(
		`${path.owner}: ${path.at} is a union, which GraphQL cannot type; keep one type, or one and null.`,
	)

/** `JSON` in a json field's types, or startup stops for a function's. */
function untyped<T extends GraphQLNullableType>(
	scope: Scope<T>,
	nullable: boolean,
	refused: () => Error,
): Typed<T> {
	if (!scope.lenient) throw refused()
	return { type: scope.leaf(JSONScalar), nullable }
}

function refType<T extends GraphQLNullableType>(
	ref: string,
	path: Path,
	scope: Scope<T>,
): Typed<T> {
	if (ref === '#') {
		return untyped(
			scope,
			false,
			() =>
				new Refused(
					`${path.owner}: ${path.at} refers to its own schema; name it with .meta({ id }).`,
				),
		)
	}
	const id = ref.startsWith('#/$defs/') ? ref.slice(8) : ''
	const node = scope.defs[id]
	if (!isNode(node)) {
		return untyped(
			scope,
			false,
			() =>
				new Refused(`${path.owner}: ${path.at} refers to ${ref}, not a $defs.`),
		)
	}
	return sharedType(id, node, path, scope)
}

/**
 * A node given an id, by its `$defs` key or its `id` keyword: one shared
 * type, or one scalar read and written whole (D-190).
 */
function sharedType<T extends GraphQLNullableType>(
	id: string,
	node: Node,
	path: Path,
	scope: Scope<T>,
): Typed<T> {
	if (!named(id)) {
		return untyped(
			scope,
			false,
			() =>
				new Refused(
					`${path.owner}: ${path.at} is named ${id}, which is not a GraphQL name; name it with .meta({ id }).`,
				),
		)
	}
	if (node['scalar'] === true) return scalarType(id, node, path, scope)
	const suffix = scope.side === 'input' ? 'Input' : ''
	return shapeType(node, { ...path, name: id, suffix }, scope)
}

/** A node read and written whole, as the scalar `name` (D-190). */
function scalarType<T extends GraphQLNullableType>(
	name: string,
	node: Node,
	path: Path,
	scope: Scope<T>,
): Typed<T> {
	const shape = shapeOf(node, scope.defs)
	const { side, types } = scope
	const scalar = types.scalar(name, side, shape, path.owner, describedBy(node))
	return { type: scope.leaf(scalar), nullable: takesNull(node) }
}

function enumType(
	node: Node,
	values: readonly unknown[],
	path: Path,
	types: DataTypes,
) {
	const names = values.filter((value) => value !== null)
	if (!names.every(isValue)) return GraphQLString
	return types.enum(path.name, names, path.owner, describedBy(node))
}

function typeOf<T extends GraphQLNullableType>(
	type: unknown,
	node: Node,
	path: Path,
	scope: Scope<T>,
): T {
	const { const: only, enum: listed } = node
	const values: readonly unknown[] =
		only === undefined ? (Array.isArray(listed) ? listed : []) : [only]
	if (type === 'boolean') return scope.leaf(GraphQLBoolean)
	// A literal number is an `Int` when each of its values is whole.
	if (type === 'integer' || type === 'number') {
		const whole = values.length > 0 && values.every(Number.isInteger)
		return scope.leaf(type === 'integer' || whole ? GraphQLInt : GraphQLFloat)
	}
	if (only !== undefined) return scope.leaf(GraphQLString)
	if (values.length > 0)
		return scope.leaf(enumType(node, values, path, scope.types))
	if (type === 'string') {
		const format = node['format']
		if (format === 'date-time') return scope.leaf(DateTime)
		if (format === 'date') return scope.leaf(DateScalar)
		// A record's id, as `z.uuid()` writes it (D-175).
		return scope.leaf(format === 'uuid' ? GraphQLID : GraphQLString)
	}
	if (type === 'array') {
		const items = isNode(node['items']) ? node['items'] : {}
		return scope.list(dataType(items, { ...path, at: `${path.at}[]` }, scope))
	}
	const { properties } = node
	if (type === 'object' && isNode(properties)) {
		const keys = Object.keys(properties)
		// A json field's key GraphQL cannot name makes its object `JSON`.
		const typed = !scope.lenient || keys.every(named)
		if (keys.length > 0 && typed) return scope.object(node, properties, path)
	}
	return scope.leaf(JSONScalar)
}

/** A node's GraphQL type, and whether it accepts `null`. */
export function dataType<T extends GraphQLNullableType>(
	node: Node,
	path: Path,
	scope: Scope<T>,
): Typed<T> {
	const { $ref: ref, id } = node
	if (typeof ref === 'string') return refType(ref, path, scope)
	// Valibot's `v.metadata` and ArkType's `.configure` keep the id here.
	if (typeof id === 'string') return sharedType(id, node, path, scope)
	return shapeType(node, path, scope)
}

/** A node's type from its own keywords, its id already read. */
function shapeType<T extends GraphQLNullableType>(
	node: Node,
	path: Path,
	scope: Scope<T>,
): Typed<T> {
	// Without an id, named by its path, as an object type is (D-125).
	if (node['scalar'] === true) return scalarType(path.name, node, path, scope)
	const variants: unknown = node['anyOf'] ?? node['oneOf']
	if (Array.isArray(variants)) {
		const others: readonly unknown[] = variants.filter(
			(variant) => !isNode(variant) || variant['type'] !== 'null',
		)
		const [only] = others
		if (others.length !== 1 || variants.length !== 2 || !isNode(only)) {
			return untyped(scope, others.length < variants.length, () => union(path))
		}
		return { type: dataType(only, path, scope).type, nullable: true }
	}
	const listed: readonly unknown[] = Array.isArray(node['type'])
		? node['type']
		: [node['type']]
	const types = listed.filter((type) => type !== undefined && type !== 'null')
	const nullable = types.length < listed.length
	if (types.length > 1) return untyped(scope, nullable, () => union(path))
	return { type: typeOf(types[0], node, path, scope), nullable }
}

/** Each property's type, required when it always holds a value. */
type Property<T extends GraphQLNullableType> = {
	readonly type: T | GraphQLNonNull<T>
	readonly description: string | undefined
	readonly extensions?: ReturnType<typeof nulls>
}

function propertiesOf<T extends GraphQLNullableType>(
	node: Node,
	properties: Node,
	path: Path,
	scope: Scope<T>,
): (readonly [string, Property<T>])[] {
	const listed: readonly unknown[] = Array.isArray(node['required'])
		? node['required']
		: []
	return Object.entries(properties).map(([key, value]) => {
		const at = `${path.at}.${key}`
		checkName(key, `${path.owner}: ${at}`)
		const child = { ...path, name: `${path.name}${upper(key)}`, at }
		const property = isNode(value) ? value : {}
		const { type, nullable } = dataType(property, child, scope)
		// A default fills an input the client leaves out.
		const defaulted =
			scope.side === 'input' && property['default'] !== undefined
		const listedKey = listed.includes(key) && !defaulted
		const required = listedKey && !nullable
		// A client may send null to an optional input (#375), and leave out
		// one that is required but nullable (#468).
		const read = nullable ? listedKey && 'filled' : !required && 'dropped'
		const input = scope.side === 'input' && read !== false
		const extensions = input ? { extensions: nulls(read) } : {}
		const field = { type: required ? new GraphQLNonNull(type) : type }
		return [
			key,
			{ ...field, description: describedBy(property), ...extensions },
		]
	})
}

/** An object type's fields, read when the schema is built. */
const fieldsOf =
	<T extends GraphQLNullableType>(
		node: Node,
		properties: Node,
		path: Path,
		scope: Scope<T>,
	) =>
	(): { [key: string]: Property<T> } =>
		Object.fromEntries(propertiesOf(node, properties, path, scope))

const listOf = <T extends GraphQLNullableType>({ type, nullable }: Typed<T>) =>
	new GraphQLList(nullable ? type : new GraphQLNonNull(type))

/** Each side's scope for `root`'s types. */
export function scopesOf(
	root: Node,
	types: DataTypes,
	lenient: boolean,
): {
	readonly output: Scope<GraphQLNullableOutputType>
	readonly input: Scope<GraphQLNullableInputType>
} {
	const shared = {
		lenient,
		defs: defsOf(root),
		types,
		leaf: (type: Leaf) => type,
	}
	const output: Scope<GraphQLNullableOutputType> = {
		...shared,
		side: 'output',
		list: listOf,
		object: (node, properties, path) =>
			types.object(
				path.name,
				JSON.stringify(node),
				path.owner,
				() =>
					new GraphQLObjectType<unknown, Context>({
						name: path.name,
						description: describedBy(node),
						fields: fieldsOf(node, properties, path, output),
					}),
			),
	}
	const input: Scope<GraphQLNullableInputType> = {
		...shared,
		side: 'input',
		list: listOf,
		object: (node, properties, path) => {
			const name = `${path.name}${path.suffix}`
			return types.input(
				name,
				JSON.stringify(node),
				path.owner,
				() =>
					new GraphQLInputObjectType({
						name,
						description: describedBy(node),
						fields: fieldsOf(node, properties, path, input),
					}),
			)
		},
	}
	return { output, input }
}

/** An output schema's type, nullable when its JSON Schema accepts `null`. */
export function outputData(
	schema: object,
	path: Path,
	types: DataTypes,
): Typed<GraphQLNullableOutputType> {
	const root = jsonSchemaOf(schema, 'output', `${path.owner}: ${path.at}`)
	return dataType(root, path, scopesOf(root, types, false).output)
}

/**
 * An object input's properties as arguments, `flat`; any other input as one
 * `input` argument (D-109).
 */
export function inputArgs(
	schema: object,
	path: Path,
	types: DataTypes,
): { readonly args: GraphQLFieldConfigArgumentMap; readonly flat: boolean } {
	const root = jsonSchemaOf(schema, 'input', `${path.owner}: ${path.at}`)
	const scope = scopesOf(root, types, false).input
	const ref = root['$ref']
	const object = typeof ref === 'string' ? scope.defs[ref.slice(8)] : root
	const properties = isNode(object) ? object['properties'] : undefined
	// A scalar is one argument, taken whole (D-190).
	const flat = isNode(object) && object['scalar'] !== true
	if (flat && object['type'] === 'object' && isNode(properties)) {
		const args = propertiesOf(object, properties, path, scope)
		return { args: Object.fromEntries(args), flat: true }
	}
	const { type, nullable } = dataType(root, path, scope)
	const description = describedBy(root)
	return {
		args: {
			input: { type: nullable ? type : new GraphQLNonNull(type), description },
		},
		flat: false,
	}
}
