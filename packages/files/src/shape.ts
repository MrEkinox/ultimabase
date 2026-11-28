// A file field's shape (D-152): the JSON Schema of what clients read, which
// REST and GraphQL type it with. It validates nothing: the plugin made the
// value.
import type { StandardSchema } from './standard.ts'
import type { FileOptions } from './field.ts'
import { isRecord } from './values.ts'

type Node = { readonly [key: string]: unknown }
type Exported = {
	readonly jsonSchema: {
		readonly input: () => Node
		readonly output: () => Node
	}
}

const string = { type: 'string' }
const size = { type: 'integer', minimum: 0 }
const nullable = (node: Node): Node =>
	Object.keys(node).length === 0 ? node : { anyOf: [node, { type: 'null' }] }

/** A field's node, with the `$defs` its inline schemas name. */
type Rooted = { readonly node: Node; readonly defs: Map<string, unknown> }

const closed = (properties: { readonly [key: string]: Node }): Node => ({
	type: 'object',
	properties,
	required: Object.keys(properties),
	additionalProperties: false,
})

/** An inline value's JSON Schema, from its schema's; any JSON without one. */
function inlineOf(inline: unknown): Node {
	if (!isRecord(inline) || !isRecord(inline['schema'])) return {}
	const standard = inline['schema']['~standard']
	const exporter = isRecord(standard) ? standard['jsonSchema'] : undefined
	const output = isRecord(exporter) ? exporter['output'] : undefined
	if (typeof output !== 'function') return {}
	const node: unknown = Reflect.apply(output, exporter, [
		{ target: 'draft-2020-12' },
	])
	if (!isRecord(node)) return {}
	const { $schema: _, ...rest } = node
	return rest
}

/**
 * Moves an inline schema's `$defs` into the field's: a `$ref` resolves at
 * the root of the schema it sits in (#378).
 */
function hoisted(key: string, node: Node, defs: Map<string, unknown>): Node {
	const { $defs: own, ...rest } = node
	for (const [id, def] of Object.entries(isRecord(own) ? own : {})) {
		const known = defs.get(id)
		if (known !== undefined && JSON.stringify(known) !== JSON.stringify(def)) {
			throw new Error(
				`inline ${key} names a schema ${id} that another inline value names with another shape; give each its own id.`,
			)
		}
		defs.set(id, def)
	}
	return rest
}

function fileNode(options: FileOptions): Rooted {
	const defs = new Map<string, unknown>()
	const inline = Object.entries(options.inline ?? {}).map(
		([key, given]) =>
			[key, nullable(hoisted(key, inlineOf(given), defs))] as const,
	)
	const variant = closed({ type: string, size, url: string })
	const variants = Object.keys(options.variants ?? {}).map(
		(key) => [key, nullable(variant)] as const,
	)
	const node = closed({
		id: { type: 'string', format: 'uuid' },
		name: string,
		type: string,
		size,
		url: string,
		inline: closed(Object.fromEntries(inline)),
		variants: closed(Object.fromEntries(variants)),
	})
	return { node, defs }
}

function nodeOf(options: FileOptions): Node {
	const { node, defs } = fileNode(options)
	const root =
		options.list === true
			? { type: 'array', items: node }
			: options.optional === true
				? nullable(node)
				: node
	return defs.size === 0 ? root : { ...root, $defs: Object.fromEntries(defs) }
}

/** What a field with `options` gives clients, as a Standard Schema. */
export const shapeOf = (
	options: FileOptions,
): StandardSchema & { readonly '~standard': Exported } => ({
	'~standard': {
		version: 1,
		vendor: 'ultimabase-files',
		validate: (value) => ({ value }),
		jsonSchema: {
			input: () => nodeOf(options),
			output: () => nodeOf(options),
		},
	},
})
