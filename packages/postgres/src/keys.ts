// A sort or group key: a column, through `one` relations (D-134, D-146), a
// count of a `many` relation's rows or of their keys (D-134, D-438), an
// aggregate of them (D-440), or a relevance (D-148). A row the relations do
// not reach gives `null`.
import type { Aggregate, Filter, GroupKey, Order } from 'ultimabase'
import type { Filters, Sql } from './filter.ts'
import type { Catalog, Kind, Table } from './names.ts'
import { sql } from './text.ts'

export function sortKey(
	filters: Filters,
	table: Table,
	alias: string,
	order: Pick<
		Order,
		'field' | 'through' | 'count' | 'distinct' | 'aggregate' | 'relevance'
	>,
	steps: NonNullable<Order['through']> = order.through ?? [],
): Sql {
	const [step, ...rest] = steps
	if (order.relevance !== undefined) {
		return sql`ts_rank(${sql.id(alias, '_search')}, ${filters.query(order.relevance)})`
	}
	if (step === undefined) {
		if (order.count === undefined) {
			return filters.column(table, alias, order.field)
		}
		return countOf(filters, table, alias, order.field, {
			...order,
			count: order.count,
		})
	}
	const field = table.fields.get(step.relation)
	if (field === undefined || field.kind === 'scalar') {
		throw new Error(`${table.model.name}.${step.relation} is not a relation.`)
	}
	const to = filters.alias()
	const reach = filters.reach(table, alias, field, to)
	const where = filters.where(field.target, to, step.where)
	const target = filters.catalog.table(field.target)
	const inner = sortKey(filters, target, to, order, rest)
	return sql`(select ${inner} from ${reach.from} where ${reach.on} and ${where} limit 1)`
}

/** What a count reads of the rows its filter selects (D-438, D-440). */
export type Tally = {
	readonly count: Filter
	readonly distinct?: readonly GroupKey[] | undefined
	readonly aggregate?: Aggregate | undefined
}

/** `operation` of `column`; a uuid has no minimum or maximum, its text has. */
export function aggregated(
	operation: string,
	column: Sql,
	kind?: Kind,
	within?: Sql,
): Sql {
	// The first or last row in `within`'s order, ties by `id` (D-449).
	if (operation === 'first' || operation === 'last') {
		const index = operation === 'first' ? sql`1` : sql`count(*)`
		return sql`(array_agg(${column} order by ${within ?? sql`1`}))[${index}]`
	}
	// As it is read, so that a filter compares the number shown.
	if (operation === 'avg' || (operation === 'sum' && kind !== 'decimal')) {
		return sql`cast(${sql.raw(operation)}(${column}) as float8)`
	}
	const text = kind === 'id' && (operation === 'min' || operation === 'max')
	const value = sql`${sql.raw(operation)}(${text ? sql`cast(${column} as text)` : column})`
	return text ? sql`cast(${value} as uuid)` : value
}

/** The kind of an aggregate's value: a minimum's, maximum's, first's or last's field's. */
export function valueKind(
	operation: Aggregate['operation'],
	kind?: Kind,
): Kind {
	if (operation !== 'count' && operation !== 'sum' && operation !== 'avg') {
		return kind ?? 'number'
	}
	return operation === 'sum' && kind === 'decimal' ? 'decimal' : 'number'
}

/** The kind of the value of `aggregate`, the view `name` of `table` reads. */
export function aggregateKind(
	catalog: Catalog,
	table: Table,
	name: string,
	{ operation, field }: Aggregate,
): Kind {
	const view = table.fields.get(name)
	if (view === undefined || view.kind === 'scalar') {
		throw new Error(`${table.model.name}.${name} is not a relation.`)
	}
	const target = catalog.table(view.target)
	return valueKind(operation, catalog.kind(target, field ?? 'id'))
}

/**
 * The rows of a `many` relation of the row that `count` selects, or with
 * `distinct` their keys, of which `select distinct` holds two `null`s the
 * same one, and no key once (D-421, D-438), or their aggregate (D-440).
 */
export function countOf(
	filters: Filters,
	table: Table,
	alias: string,
	name: string,
	{ count: where, distinct, aggregate }: Tally,
): Sql {
	const field = table.fields.get(name)
	if (field === undefined || field.kind === 'scalar') {
		throw new Error(`${table.model.name}.${name} is not a relation.`)
	}
	const to = filters.alias()
	const reach = filters.reach(table, alias, field, to)
	const filter = filters.where(field.target, to, where)
	const rows = sql`${reach.from} where ${reach.on} and ${filter}`
	const target = filters.catalog.table(field.target)
	if (aggregate !== undefined) {
		const on = aggregate.field ?? 'id'
		const column = filters.column(target, to, on)
		const kind = filters.catalog.kind(target, on)
		return sql`(select ${aggregated(aggregate.operation, column, kind)} from ${rows})`
	}
	const counted = sql`select cast(count(*) as integer) from`
	if (distinct === undefined) return sql`(${counted} ${rows})`
	// No key: one when a row is there, which an exists sorts by (D-438).
	if (distinct.length === 0) {
		return sql`cast(exists (select 1 from ${rows}) as integer)`
	}
	const keys = distinct.map((each) => sortKey(filters, target, to, each))
	const keyed = sql.id(filters.alias())
	return sql`(${counted} (select distinct ${sql.join(keys)} from ${rows}) as ${keyed})`
}
