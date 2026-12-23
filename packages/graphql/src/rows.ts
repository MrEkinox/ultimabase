// The row budget (D-107): a document that may return more than `maxRows`
// rows, or reads and writes more than `maxRoots` times at its root, is
// refused before it runs. Each list counts the rows it asks for, times the
// rows of the lists above it. Each relation a list's `orderBy` goes through
// counts one level of `maxDepth` under the list (D-134), whose level counts
// no connection or edge (D-185). Each field counts one value per row above
// it: past 50 values a row of `maxRows`, or a row a live list reads, the
// document is refused (D-349).
import { valued } from 'ultimabase/internal'
import type {
	FieldNode,
	GraphQLObjectType,
	ValidatedExecutionArgs,
} from 'graphql'
import {
	getArgumentValues,
	getNamedType,
	GraphQLError,
	isObjectType,
} from 'graphql'
import { oneOfsOf, sortDepth } from '@ultimabase/http/internal'
import type { Info, Selecting } from './select.ts'
import { grouped } from './select.ts'
import type { Entry, Registry } from './registry.ts'

/**
 * What a field reads: one row, a list of a model's rows, or a function's
 * list, which counts `take` rows (D-109).
 */
export type Read =
	| { readonly kind: 'one' }
	| { readonly kind: 'many'; readonly entry: Entry }
	| { readonly kind: 'list'; readonly size: number }

const one: Read = { kind: 'one' }
/** Each a query or a write of its own, a count one more. */
const maxRoots = 20
const responseKey = (node: FieldNode) => node.alias?.value ?? node.name.value

// `take` for none or a negative number; above `maxTake`, the list refuses.
const sizeOf = (entry: Entry, asked: unknown): number =>
	typeof asked === 'number' && asked >= 0
		? Math.min(asked, entry.maxTake)
		: entry.take

/** Whether a field is asked for twice under other names, at any depth. */
function repeated(info: Info, nodes: readonly Selecting[]): boolean {
	const names = new Set<string>()
	for (const fields of grouped(info, nodes, responseKey).values()) {
		const name = fields[0].name.value
		if (names.has(name) || repeated(info, fields)) return true
		names.add(name)
	}
	return false
}

/** The reads of the root query, by field name. */
function rootReads(registry: Registry): ReadonlyMap<string, Read> {
	const reads = new Map<string, Read>()
	for (const entry of registry.entries.values()) {
		if (!entry.visible) continue
		reads.set(entry.single, one)
		reads.set(entry.list, { kind: 'many', entry })
	}
	return reads
}

/** The reads of a model's type, by field name. */
function modelReads(registry: Registry, { model }: Entry) {
	const reads = new Map<string, Read>()
	for (const field of model.fields) {
		if (field.kind === 'scalar') continue
		reads.set(
			field.name,
			field.kind === 'one' || valued(field)
				? one
				: { kind: 'many', entry: registry.entry(field.target) },
		)
	}
	// A `oneOf` reads one row, of one of its kinds (D-247).
	for (const { name } of oneOfsOf(model)) reads.set(name, one)
	return reads
}

/** What a document, or a live list in it, returns; `reads`, the rows read for it. */
type Tally = { rows: number; values: number; reads: number }

export type Limits = { readonly maxRows: number; readonly maxDepth: number }

/** The refusal of a document that may return more than `maxRows` rows. */
export function rowBudget(
	registry: Registry,
	{ maxRows, maxDepth }: Limits,
	functions: ReadonlyMap<string, ReadonlyMap<string, Read>>,
): (args: ValidatedExecutionArgs) => GraphQLError | undefined {
	const roots = rootReads(registry)
	const models = new Map(
		[...registry.entries].map(([name, entry]) => [
			name,
			modelReads(registry, entry),
		]),
	)
	const list = registry.settings.pagination === 'list'
	const readOf = (
		type: GraphQLObjectType,
		root: string,
		name: string,
	): Read | undefined => {
		const called = functions.get(type.name)
		if (called?.has(name) === true) return called.get(name)
		if (root === 'mutation') return one
		if (root === 'query') return roots.get(name)
		return models.get(type.name)?.get(name)
	}
	return (args) => {
		const info: Info = {
			fragments: args.fragmentDefinitions,
			variableValues: args.variableValues,
		}
		const total: Tally = { rows: 0, values: 0, reads: 0 }
		let wide = false
		const { operation } = args
		const maxValues = maxRows * 50
		// A connection reads one row past its page, whose relations are read too:
		// each nested `first: 1` doubles the rows read, and `first: 0` hides
		// them (D-480).
		const maxReads =
			operation.operation === 'subscription' ? maxValues : maxRows * 2
		let rootFields = 0
		let deepest = 0
		// Each alias of an introspection's list multiplies its answer (D-481).
		let schemas = 0
		let again = false
		// The function's or virtual's list above the row past `maxRows` (D-109).
		let blamed: { name: string; size: number } | undefined
		const walk = (
			type: GraphQLObjectType,
			nodes: readonly Selecting[],
			times: number,
			root: string,
			level: number,
			tally: Tally = total,
			live = false,
			through?: { name: string; size: number },
			timesRead = times,
		): void => {
			for (const fields of grouped(info, nodes, responseKey).values()) {
				if (total.rows > maxRows || tally.values > maxValues) return
				// One per row above it, `__typename` included, and one under an empty
				// page, whose fields are walked for the rows they read.
				tally.values += times || 1
				const [node] = fields
				const field = type.getFields()[node.name.value]
				if (field === undefined) {
					if (node.selectionSet === undefined) continue
					rootFields += 1
					if (node.name.value === '__schema') schemas += 1
					again ||= schemas > 1 || repeated(info, fields)
					continue
				}
				const read = readOf(type, root, node.name.value)
				// A live row's and list's rows are bounded by `maxLive` instead
				// (D-154); a live row's values count, a live list returns at most 50
				// values a row it reads (D-349).
				const liveRow = root === 'subscription' && read === undefined
				const kept = liveRow ? roots.get(node.name.value) : undefined
				const named = getNamedType(field.type)
				if (kept?.kind === 'many' && isObjectType(named)) {
					// One row it follows and the rows it nests, whatever its window:
					// past `maxValues`, the count stops and the list is refused.
					const own = { rows: 1, values: 0, reads: 1 }
					walk(named, fields, 1, '', level + 1, own)
					wide = own.values > Math.min(own.rows * 50, maxValues)
					total.reads += own.reads
					continue
				}
				let each = times
				let eachRead = timesRead
				if (read?.kind === 'many') {
					const asked = getArgumentValues(field, node, args.variableValues)
					const size = sizeOf(
						read.entry,
						list ? asked['take'] : (asked['last'] ?? asked['first']),
					)
					// A count reads the rows it counts, however few the page returns.
					deepest = Math.max(deepest, level + sortDepth(asked['orderBy']))
					const counted = grouped(info, fields).has('totalCount')
					each *= counted ? Math.max(size, read.entry.take) : size
					eachRead *= list ? size : size + 1
					if (counted && root !== '') rootFields += 1
				} else if (read?.kind === 'list') {
					each *= read.size
					eachRead *= read.size
				}
				const name =
					root === '' ? `${type.name}.${node.name.value}` : node.name.value
				const via = read?.kind === 'list' ? { name, size: read.size } : through
				if (read !== undefined && !live) tally.rows += each
				if (read !== undefined) tally.reads += eachRead
				if (total.rows > maxRows) blamed ??= via
				if (root !== '') rootFields += 1
				// A connection's and an edge's fields are no level (D-185).
				const below = registry.wrappers.has(type.name) ? level : level + 1
				if (isObjectType(named) && eachRead > 0) {
					walk(
						named,
						fields,
						each,
						'',
						below,
						tally,
						live || liveRow,
						via,
						eachRead,
					)
				}
			}
		}
		const type = args.schema.getRootType(operation.operation)
		// `validateExecutionArgs` refused an operation the schema has no root for.
		if (type) walk(type, [operation], 1, operation.operation, 1)
		if (deepest > maxDepth) {
			return new GraphQLError(
				`The document is nested ${deepest} levels deep, its orderBy included; the most is ${maxDepth}.`,
			)
		}
		if (rootFields > maxRoots) {
			return new GraphQLError(
				`The document asks for more than ${maxRoots} root fields, a totalCount counted as one more. Send several documents.`,
			)
		}
		if (again) {
			return new GraphQLError(
				'The introspection asks for a field twice under other names. Ask for it once.',
			)
		}
		if (total.rows > maxRows) {
			const asked = `The document asks for more than ${maxRows.toLocaleString('en-US')} rows.`
			if (blamed !== undefined) {
				return new GraphQLError(
					`${asked} ${blamed.name} counts as take (${blamed.size}) rows, since no argument shortens it: select fewer rows under it.`,
				)
			}
			const fewer = list ? 'take' : 'first or last'
			return new GraphQLError(`${asked} Ask for fewer with ${fewer}.`)
		}
		if (total.reads > maxReads) {
			return new GraphQLError(
				`The document reads more than ${maxReads.toLocaleString('en-US')} rows, the one past each page included. Nest fewer lists.`,
			)
		}
		if (total.values > maxValues) {
			return new GraphQLError(
				`The document returns more than ${maxValues.toLocaleString('en-US')} values. Select fewer fields, aliases or rows.`,
			)
		}
		if (!wide) return undefined
		return new GraphQLError(
			'The document returns more than 50 values a row. Select fewer fields or aliases.',
		)
	}
}
