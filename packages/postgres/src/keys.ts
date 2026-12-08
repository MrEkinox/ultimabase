// A sort or group key: a column, through `one` relations (D-134, D-146), a
// count of a `many` relation's rows or of their keys (D-134, D-438), or a
// relevance (D-148). A row the relations do not reach gives `null`.
import type { Filter, GroupKey, Order } from 'ultimabase'
import type { Filters, Sql } from './filter.ts'
import type { Table } from './names.ts'
import { sql } from './text.ts'

export function sortKey(
	filters: Filters,
	table: Table,
	alias: string,
	order: Pick<Order, 'field' | 'through' | 'count' | 'distinct' | 'relevance'>,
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
		const { field, count: where, distinct } = order
		return countOf(filters, table, alias, field, where, distinct)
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

/**
 * The rows of a `many` relation of the row that `where` selects, or with
 * `distinct` their keys, of which `select distinct` holds two `null`s the
 * same one, and no key once (D-421, D-438).
 */
export function countOf(
	filters: Filters,
	table: Table,
	alias: string,
	name: string,
	where: Filter,
	distinct?: readonly GroupKey[],
): Sql {
	const field = table.fields.get(name)
	if (field === undefined || field.kind === 'scalar') {
		throw new Error(`${table.model.name}.${name} is not a relation.`)
	}
	const to = filters.alias()
	const reach = filters.reach(table, alias, field, to)
	const filter = filters.where(field.target, to, where)
	const rows = sql`${reach.from} where ${reach.on} and ${filter}`
	const counted = sql`select cast(count(*) as integer) from`
	if (distinct === undefined) return sql`(${counted} ${rows})`
	// No key: one when a row is there, which an exists sorts by (D-438).
	if (distinct.length === 0) {
		return sql`cast(exists (select 1 from ${rows}) as integer)`
	}
	const target = filters.catalog.table(field.target)
	const keys = distinct.map((each) => sortKey(filters, target, to, each))
	const keyed = sql.id(filters.alias())
	return sql`(${counted} (select distinct ${sql.join(keys)} from ${rows}) as ${keyed})`
}
