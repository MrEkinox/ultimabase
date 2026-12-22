// A normalized `where` as SQL (D-73): PostgreSQL's three-valued logic is the
// one `memory()` mimics, and a relation condition is an `exists` subquery.
import { sql } from './text.ts'
import type { Condition, Filter, SchemaField } from 'ultimabase'
import { compares, jsonPath } from './json-filter.ts'
import { aggregateKind, countOf } from './keys.ts'
import type { Sql } from './logic.ts'
import { all, any, pattern } from './logic.ts'
import type { Catalog, Kind, Table } from './names.ts'

export type { Sql } from './logic.ts'
export { all, any } from './logic.ts'

type Relation = Extract<SchemaField, { readonly kind: 'one' | 'many' }>

/** The rows a relation reaches: `from`, then what ties them to the row. */
export type Reach = { readonly from: Sql; readonly on: Sql }

export const uuid: RegExp =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * A value as a parameter of its column's type. A date goes in UTC: `pg`
 * writes it in local time to the minute, and a local offset of an old date
 * has seconds, as Paris's +00:09:21 before 1911.
 */
export function value(kind: Kind, item: unknown): Sql {
	if (kind === 'json' && item !== null) {
		return sql`cast(${JSON.stringify(item)} as jsonb)`
	}
	if (kind.endsWith('[]')) {
		return sql`cast(${item} as ${sql.raw(kind)})`
	}
	return item instanceof Date ? sql`${item.toISOString()}` : sql`${item}`
}

/** Values as one parameter, however many: one text, planned once (D-325). */
function array(kind: Kind, items: readonly unknown[]): Sql {
	if (kind === 'json') {
		return sql`cast(${items.map((item) => JSON.stringify(item))} as jsonb[])`
	}
	return sql`${items.map((item) => (item instanceof Date ? item.toISOString() : item))}`
}

export function isFilters(
	item: Condition | readonly Filter[],
): item is readonly Filter[] {
	return Array.isArray(item)
}

export class Filters {
	readonly catalog: Catalog
	/** The tables the compiled conditions reach, besides their own. */
	readonly tables: Set<string> = new Set()
	/** A write's change index → the CTE of its delete, for `removedBy`. */
	readonly removed: ReadonlyMap<number, string>
	/** The statement reads committed rows alone, outside a transaction (D-320). */
	readonly committed: boolean
	private next = 0

	constructor(
		catalog: Catalog,
		options: {
			readonly removed?: ReadonlyMap<number, string>
			readonly committed?: boolean
		} = {},
	) {
		this.catalog = catalog
		this.removed = options.removed ?? new Map()
		this.committed = options.committed ?? false
	}

	/** A table alias no other part of the statement uses. */
	alias(): string {
		this.next += 1
		return `t${this.next}`
	}

	column(table: Table, alias: string, name: string): Sql {
		return sql.id(alias, this.catalog.column(table, name))
	}

	where(model: string, alias: string, filter: Filter | undefined): Sql {
		if (filter === undefined) return sql`true`
		const table = this.catalog.table(model)
		const parts: Sql[] = []
		for (const [key, condition] of Object.entries(filter)) {
			if (condition === undefined) continue
			if (key === 'AND' || key === 'OR' || key === 'NOT') {
				const list = (filter[key] ?? []).map((part) =>
					this.where(model, alias, part),
				)
				if (key === 'AND') parts.push(all(list))
				else if (key === 'OR') parts.push(any(list))
				else parts.push(all(list.map((part) => sql`(not ${part})`)))
			} else if (isFilters(condition)) {
				throw new Error(`${model}.${key} takes a condition, not a list.`)
			} else if (condition.search !== undefined) {
				parts.push(
					sql`${sql.id(alias, '_search')} @@ ${this.query(condition.search)}`,
				)
			} else {
				const field = table.fields.get(key)
				parts.push(
					field === undefined || field.kind === 'scalar'
						? this.scalar(table, alias, key, condition)
						: this.relation(table, alias, field, condition),
				)
			}
		}
		return all(parts)
	}

	/** `text` as `websearch_to_tsquery` reads it, in the catalog's language (D-148). */
	query(text: string): Sql {
		return sql`websearch_to_tsquery(cast(${this.catalog.language} as regconfig), ${text})`
	}

	/** The rows of `field`'s target, aliased `to`, that `alias`'s row reaches. */
	reach(table: Table, alias: string, field: Relation, to: string): Reach {
		const target = this.catalog.table(field.target)
		this.tables.add(target.name)
		const from = sql`${sql.id(target.name)} as ${sql.id(to)}`
		if (field.kind === 'one' && field.stored) {
			return {
				from,
				on: sql`${sql.id(to, 'id')} = ${this.column(table, alias, field.name)}`,
			}
		}
		if (field.kind === 'many' && field.join) {
			// A view reads the join of its relation (D-151).
			const name = field.from ?? field.name
			const join = this.catalog.join(table.model.name, name)
			this.tables.add(join.table)
			const link = this.alias()
			return {
				from: sql`${from} join ${sql.id(join.table)} as ${sql.id(link)} on ${sql.id(link, join.other)} = ${sql.id(to, 'id')}`,
				on: sql`${sql.id(link, join.self)} = ${sql.id(alias, 'id')}`,
			}
		}
		const key = this.column(target, to, field.inverse)
		const inverse = target.fields.get(field.inverse)
		// An `exists` in an `or` reads every key of a hashed subquery: a null
		// one reaches no row, and its index reads only the others (D-319).
		const set =
			inverse?.kind === 'one' && inverse.optional
				? sql` and ${key} is not null`
				: sql``
		return { from, on: sql`${key} = ${sql.id(alias, 'id')}${set}` }
	}

	private exists(
		table: Table,
		alias: string,
		field: Relation,
		filter: Filter,
		test: (inner: Sql) => Sql = (inner) => inner,
	): Sql {
		const to = this.alias()
		const { from, on } = this.reach(table, alias, field, to)
		const inner = this.where(field.target, to, filter)
		return sql`exists (select from ${from} where ${on} and ${test(inner)})`
	}

	/**
	 * A committed key names a row (D-99): outside a transaction, a stored
	 * key's target with one id is the key's own test, planned faster (D-320).
	 */
	private keyed(
		table: Table,
		alias: string,
		field: Relation,
		filter: Filter,
	): Sql | undefined {
		if (!this.committed || field.kind !== 'one' || !field.stored)
			return undefined
		const { id, ...others } = filter
		if (id === undefined || isFilters(id) || Object.keys(others).length > 0) {
			return undefined
		}
		const { equals, ...rest } = id
		if (typeof equals !== 'string' || Object.keys(rest).length > 0)
			return undefined
		this.tables.add(this.catalog.table(field.target).name)
		const key = this.column(table, alias, field.name)
		const equal = this.equal(key, 'id', equals)
		return field.optional ? sql`(${equal} and ${key} is not null)` : equal
	}

	private relation(
		table: Table,
		alias: string,
		field: Relation,
		condition: Condition,
	): Sql {
		if (condition.count !== undefined) {
			// The count compared by the number operators (D-438), an aggregate
			// by its value's (D-440).
			const { count, distinct, aggregate, ...compare } = condition
			const tally = { count, distinct, aggregate }
			const counted = countOf(this, table, alias, field.name, tally)
			const kind =
				aggregate === undefined
					? 'number'
					: aggregateKind(this.catalog, table, field.name, aggregate)
			return this.compare(counted, kind, compare)
		}
		const parts: Sql[] = []
		const exists = (filter: Filter) =>
			this.keyed(table, alias, field, filter) ??
			this.exists(table, alias, field, filter)
		if (condition.is !== undefined) {
			parts.push(
				condition.is === null ? sql`(not ${exists({})})` : exists(condition.is),
			)
		}
		if (condition.isNot !== undefined) {
			parts.push(
				condition.isNot === null
					? exists({})
					: sql`(not ${exists(condition.isNot)})`,
			)
		}
		if (condition.some !== undefined) parts.push(exists(condition.some))
		if (condition.every !== undefined) {
			const failing = this.exists(
				table,
				alias,
				field,
				condition.every,
				(inner) => sql`(${inner}) is false`,
			)
			parts.push(sql`(not ${failing})`)
		}
		if (condition.none !== undefined) {
			parts.push(sql`(not ${exists(condition.none)})`)
		}
		if (condition.removedBy !== undefined) {
			// The key names a row an earlier delete of the write removed.
			const removed = this.removed.get(condition.removedBy)
			if (removed === undefined) throw new Error('No such delete.')
			const key = this.column(table, alias, field.name)
			parts.push(sql`${key} in (select "id" from ${sql.id(removed)})`)
		}
		return all(parts)
	}

	private scalar(
		table: Table,
		alias: string,
		name: string,
		condition: Condition,
	): Sql {
		const column = this.column(table, alias, name)
		const kind = this.catalog.kind(table, name)
		const lowered =
			(kind === 'string' || kind === 'enum') &&
			table.uniques.some(
				(unique) => unique.lower === true && unique.fields.includes(name),
			)
		const trigrams = table.model.indexes.some(
			(index) => index.contains && index.fields.includes(name),
		)
		const index = lowered ? 'lower' : trigrams ? 'trigrams' : undefined
		return this.compare(column, kind, condition, index)
	}

	/**
	 * A value of `kind`, a column or an aggregate (D-149), meets `condition`;
	 * an insensitive equality reads the column's `index`, a case-insensitive
	 * key's (D-170) or a `contains` index's.
	 */
	compare(
		column: Sql,
		kind: Kind,
		condition: Condition,
		index?: 'lower' | 'trigrams',
	): Sql {
		if (condition.path !== undefined) return jsonPath(column, condition)
		// An id matches and compares as its string, as in `memory()`.
		const cast = kind === 'id' ? sql`cast(${column} as text)` : column
		// A string field's operators ignore case with `ilike` (D-140). Its
		// `collate "C"` folds ASCII only: the database's locale folds the rest.
		// `contains` and `endsWith` read the column so in both modes, as a
		// trigram index does; a B-tree serves the rest (D-141).
		const insensitive = condition.mode === 'insensitive'
		const collated = sql`(${cast} collate "default")`
		const text = insensitive ? collated : cast
		const like = sql.raw(insensitive ? 'ilike' : 'like')
		const parts: Sql[] = []
		for (const [operator, operand] of Object.entries(condition)) {
			if (operand === undefined || operator === 'mode') continue
			switch (operator) {
				case 'equals':
				case 'not': {
					const equal =
						operand === null
							? sql`${column} is null`
							: index === 'lower' && insensitive
								? sql`lower(${collated}) = lower(cast(${operand} as text))`
								: insensitive
									? sql`${text} ilike ${pattern(operand, '', '')}`
									: this.equal(column, kind, operand)
					parts.push(operator === 'equals' ? equal : sql`(not ${equal})`)
					break
				}
				case 'in':
				case 'notIn': {
					const found = insensitive
						? this.like(text, operand, index)
						: this.member(column, kind, operand)
					parts.push(operator === 'in' ? found : sql`(not ${found})`)
					break
				}
				case 'has':
					parts.push(sql`${column} @> ${value(kind, [operand])}`)
					break
				case 'hasSome':
					parts.push(sql`${column} && ${value(kind, operand)}`)
					break
				case 'hasEvery':
					parts.push(sql`${column} @> ${value(kind, operand)}`)
					break
				case 'isEmpty':
					parts.push(
						operand === true
							? sql`cardinality(${column}) = 0`
							: sql`cardinality(${column}) > 0`,
					)
					break
				case 'contains':
					parts.push(sql`${collated} ${like} ${pattern(operand, '%', '%')}`)
					break
				case 'startsWith':
					parts.push(sql`${text} ${like} ${pattern(operand, '', '%')}`)
					break
				case 'endsWith':
					parts.push(sql`${collated} ${like} ${pattern(operand, '%', '')}`)
					break
				default: {
					const right = value(kind, operand)
					const compare = compares[operator]
					if (compare === undefined) {
						throw new Error(`Unknown operator ${operator}.`)
					}
					parts.push(sql`${text} ${sql.raw(compare)} ${right}`)
				}
			}
		}
		return all(parts)
	}

	/** A string that is not an id equals no id, as in `memory()` (D-98). */
	private equal(column: Sql, kind: Kind, operand: unknown): Sql {
		if (kind === 'id' && !(typeof operand === 'string' && uuid.test(operand))) {
			return sql`false`
		}
		return sql`${column} = ${value(kind, operand)}`
	}

	/** `in`: no item is false; an item no known value equals is dropped. */
	private member(column: Sql, kind: Kind, operand: unknown): Sql {
		const list: readonly unknown[] = Array.isArray(operand) ? operand : []
		if (list.length === 0) return sql`false`
		const items = list.filter(
			(item) =>
				item !== null &&
				(kind !== 'id' || (typeof item === 'string' && uuid.test(item))),
		)
		if (items.length === 0) {
			return sql`(case when ${column} is null then null else false end)`
		}
		return sql`${column} = any(${array(kind, items)})`
	}

	/**
	 * `in` ignoring case (D-488): each row is lowered once, whatever the
	 * list's length, where an `ilike` runs for each item. Only a trigram
	 * index makes those cheaper, for a short list.
	 */
	private like(
		text: Sql,
		operand: unknown,
		index: 'lower' | 'trigrams' | undefined,
	): Sql {
		const list: readonly unknown[] = Array.isArray(operand) ? operand : []
		if (list.length === 0) return sql`false`
		if (index === 'trigrams' && list.length <= 20) {
			const patterns = list.map((item) => pattern(item, '', ''))
			return sql`${text} ilike any(cast(${patterns} as text[]))`
		}
		const items = sql`select lower("v") from unnest(cast(${list} as text[])) as "v"`
		return index === 'lower'
			? sql`lower(${text}) = any(array(${items}))`
			: sql`lower(${text}) in (${items})`
	}
}
