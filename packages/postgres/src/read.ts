// A read as one statement (D-46): every list, the root's and each included
// `many`, is a JSON array the database builds, so relations at any depth
// cost no extra round trip (D-285).
import { sql } from './text.ts'
import type {
	CountRead,
	Filter,
	GroupKey,
	Lock,
	Nested,
	Order,
	Read,
	Sort,
} from 'ultimabase'
import type { Reach, Sql } from './filter.ts'
import { all, Filters } from './filter.ts'
import { idsAlone, linked } from './ids.ts'
import type { Catalog, Table } from './names.ts'

const empty = sql`cast('[]' as json)`

/**
 * The row lock a write takes (D-334): an update's lets a new reference to
 * the row in, as PostgreSQL's own update does; a delete's keeps it out.
 */
export function locking(lock: Lock): Sql {
	return lock === 'delete' ? sql`for update` : sql`for no key update`
}

/**
 * PostgreSQL takes at most 100 arguments: 50 pairs per call. Only jsonb joins
 * two objects, so a wider row pays for it.
 */
function object(pairs: readonly (readonly [string, Sql])[]): Sql {
	const build = sql.raw(
		pairs.length > 50 ? 'jsonb_build_object' : 'json_build_object',
	)
	const chunks: Sql[] = []
	for (let at = 0; at < pairs.length; at += 50) {
		const items = pairs
			.slice(at, at + 50)
			.flatMap(([key, item]) => [sql.lit(key), item])
		chunks.push(sql`${build}(${sql.join(items)})`)
	}
	return sql.join(chunks, sql` || `)
}

const flip = (order: Order): Order => ({
	...order,
	direction: order.direction === 'asc' ? 'desc' : 'asc',
	...(order.nulls && { nulls: order.nulls === 'first' ? 'last' : 'first' }),
})

/** Whether `null` sorts after every value (D-149). */
const nullsLast = ({ direction, nulls }: Sort) =>
	(nulls ?? (direction === 'asc' ? 'last' : 'first')) === 'last'

/** A sort key in `ORDER BY`; PostgreSQL's default `null`s are D-94's. */
export const sorted = (key: Sql, { direction, nulls }: Sort): Sql =>
	sql`${key} ${sql.raw(direction)}${nulls ? sql.raw(` nulls ${nulls}`) : sql``}`

/** Whether a sort key is a plain column that no row leaves `null`. */
const filled = (table: Table, order: Order): boolean => {
	if (order.count !== undefined || order.relevance !== undefined) return false
	if (order.through !== undefined && order.through.length > 0) return false
	const field = table.fields.get(order.field)
	return field === undefined || (field.kind === 'scalar' && !field.optional)
}

/** The first sort keys one row comparison can stand for: filled, one way. */
const leading = (table: Table, order: readonly Order[]): readonly Order[] => {
	const end = order.findIndex(
		(each) => each.direction !== order[0]?.direction || !filled(table, each),
	)
	return end === -1 ? order : order.slice(0, end)
}

export class Compiler {
	readonly filters: Filters
	readonly catalog: Catalog

	constructor(catalog: Catalog, committed = false) {
		this.catalog = catalog
		this.filters = new Filters(catalog, { committed })
	}

	/** The rows `nested` selects among those `reach` gives, as a JSON array. */
	list(model: string, nested: Nested, reach: Reach, alias: string): Sql {
		const take = nested.take
		if (take === 0) return empty
		const table = this.catalog.table(model)
		const backward = take !== undefined && take < 0
		const given = nested.orderBy ?? [{ field: 'id', direction: 'asc' }]
		const order = backward ? given.map(flip) : given
		const by = sql.join(
			order.map((each) => sorted(this.key(table, alias, each), each)),
		)
		const conditions = [
			reach.on,
			this.filters.where(model, alias, nested.where),
		]
		let from = reach.from
		if (nested.cursor !== undefined) {
			this.filters.tables.add(table.name)
			const cursor = this.filters.alias()
			const found = this.filters.alias()
			const keys = order.map(
				(each, at) =>
					sql`${this.key(table, found, each)} as ${sql.id(`k${at}`)}`,
			)
			const where = this.filters.where(model, found, nested.cursor)
			from = sql`${from} cross join (select ${sql.join(keys)} from ${sql.id(table.name)} as ${sql.id(found)} where ${where} limit 1) as ${sql.id(cursor)}`
			conditions.push(this.keyset(table, alias, cursor, order))
			// `keyset` already implies this; PostgreSQL can only start its index
			// walk here, where a row's place in the table no longer costs (D-289).
			const steady = leading(table, order)
			if (steady.length > 0) {
				const keysOf = (of: string) =>
					sql.join(steady.map((each) => this.key(table, of, each)))
				const start = sql`(select ${keysOf(found)} from ${sql.id(table.name)} as ${sql.id(found)} where ${where} limit 1)`
				conditions.push(
					steady[0]?.direction === 'asc'
						? sql`(${keysOf(alias)}) >= ${start}`
						: sql`(${keysOf(alias)}) <= ${start}`,
				)
			}
		}
		const limit = take === undefined ? sql`` : sql` limit ${Math.abs(take)}`
		const skip = nested.skip ?? 0
		const offset = skip === 0 ? sql`` : sql` offset ${skip}`
		const row = this.row(model, alias, nested)
		// The aggregate reads the rows in the order they come, and nothing stands
		// between it and their sort; only a backward list has to turn them round.
		const numbered = backward
			? sql`, row_number() over (order by ${by}) as "n"`
			: sql``
		const rows = sql`select ${row} as "r"${numbered} from ${from} where ${all(conditions)} order by ${by}${limit}${offset}`
		const turned = backward ? sql` order by "n" desc` : sql``
		return sql`(select coalesce(json_agg("q"."r"${turned}), ${empty}) from (${rows}) as "q")`
	}

	/**
	 * The rows at or after the cursor in `order`, `null` where it sorts, as
	 * `memory()` compares: `a ≥ c` is `a > c`, or `a = c` and the next key
	 * decides.
	 */
	private keyset(
		table: Table,
		alias: string,
		cursor: string,
		order: readonly Order[],
	): Sql {
		let result: Sql = sql`true`
		for (const [at, each] of [...order.entries()].toReversed()) {
			const a = this.key(table, alias, each)
			const c = sql.id(cursor, `k${at}`)
			const beyond =
				each.direction === 'asc' ? sql`${a} > ${c}` : sql`${a} < ${c}`
			const nulls = nullsLast(each)
				? sql`(${a} is null and ${c} is not null)`
				: sql`(${a} is not null and ${c} is null)`
			const after = sql`(${beyond} or ${nulls})`
			result = sql`(${after} or (${a} is not distinct from ${c} and ${result}))`
		}
		return result
	}

	/**
	 * A sort key: a column, through `one` relations, or a count; a row the
	 * relations do not reach gives `null` (D-134). A relevance is `ts_rank`'s
	 * (D-148).
	 */
	key(
		table: Table,
		alias: string,
		order: Pick<Order, 'field' | 'through' | 'count' | 'relevance'>,
		steps: NonNullable<Order['through']> = order.through ?? [],
	): Sql {
		const [step, ...rest] = steps
		if (order.relevance !== undefined) {
			return sql`ts_rank(${sql.id(alias, '_search')}, ${this.filters.query(order.relevance)})`
		}
		if (step === undefined) {
			if (order.count === undefined) {
				return this.filters.column(table, alias, order.field)
			}
			return this.count(table, alias, order.field, order.count)
		}
		const field = table.fields.get(step.relation)
		if (field === undefined || field.kind === 'scalar') {
			throw new Error(`${table.model.name}.${step.relation} is not a relation.`)
		}
		const to = this.filters.alias()
		const reach = this.filters.reach(table, alias, field, to)
		const where = this.filters.where(field.target, to, step.where)
		const key = this.key(this.catalog.table(field.target), to, order, rest)
		return sql`(select ${key} from ${reach.from} where ${reach.on} and ${where} limit 1)`
	}

	/** The rows of a `many` relation of the row that `where` selects. */
	private count(table: Table, alias: string, name: string, where: Filter): Sql {
		const field = table.fields.get(name)
		if (field === undefined || field.kind === 'scalar') {
			throw new Error(`${table.model.name}.${name} is not a relation.`)
		}
		const to = this.filters.alias()
		const reach = this.filters.reach(table, alias, field, to)
		const rows = this.filters.where(field.target, to, where)
		return sql`(select cast(count(*) as integer) from ${reach.from} where ${reach.on} and ${rows})`
	}

	/**
	 * A scalar column, a date as its milliseconds since the epoch, which
	 * decode faster than text, a decimal as text, which JSON would make a
	 * number (D-145).
	 */
	private scalar(table: Table, alias: string, name: string): Sql {
		const column = this.filters.column(table, alias, name)
		const kind = this.catalog.kind(table, name)
		if (kind === 'decimal') return sql`cast(${column} as text)`
		return kind === 'dateTime'
			? sql`floor(extract(epoch from ${column}) * 1000)`
			: column
	}

	/** A stored `one` as `{ id }`, from its key. */
	private keyed(table: Table, alias: string, name: string): Sql {
		const key = this.filters.column(table, alias, name)
		return sql`case when ${key} is null then null else json_build_object('id', ${key}) end`
	}

	/** A row as JSON: its fields, each `one` as `{ id }`, then its includes. */
	row(model: string, alias: string, nested: Nested): Sql {
		const table = this.catalog.table(model)
		const pairs = new Map<string, Sql>()
		const fields = nested.fields && new Set(['id', ...nested.fields])
		const reads = (name: string) => fields?.has(name) ?? true
		for (const name of ['id', 'createdAt', 'updatedAt'].filter(reads)) {
			pairs.set(name, this.scalar(table, alias, name))
		}
		for (const field of table.model.fields) {
			if (!reads(field.name)) continue
			if (field.kind === 'scalar') {
				pairs.set(field.name, this.scalar(table, alias, field.name))
			} else if (field.kind === 'one' && field.stored) {
				pairs.set(field.name, this.keyed(table, alias, field.name))
			} else if (field.kind === 'one' && field.from === undefined) {
				// A view's row is the one its filter keeps, read by `include` (D-240).
				const to = this.filters.alias()
				const reach = this.filters.reach(table, alias, field, to)
				pairs.set(
					field.name,
					sql`(select json_build_object('id', ${sql.id(to, 'id')}) from ${reach.from} where ${reach.on} limit 1)`,
				)
			}
		}
		for (const [name, inner] of Object.entries(nested.include ?? {})) {
			const field = table.fields.get(name)
			if (field === undefined || field.kind === 'scalar') continue
			if (
				field.kind === 'one' &&
				field.stored &&
				idsAlone(this.filters, inner)
			) {
				pairs.set(name, this.keyed(table, alias, name))
				continue
			}
			const to = this.filters.alias()
			if (field.kind === 'many') {
				const reach =
					linked(this.filters, this.catalog, table, alias, field, to, inner) ??
					this.filters.reach(table, alias, field, to)
				pairs.set(name, this.list(field.target, inner, reach, to))
				continue
			}
			const reach = this.filters.reach(table, alias, field, to)
			const where = this.filters.where(field.target, to, inner.where)
			const row = this.row(field.target, to, inner)
			// No limit: a view keeping two rows fails the read (D-249).
			pairs.set(
				name,
				sql`(select ${row} from ${reach.from} where ${reach.on} and ${where})`,
			)
		}
		const counts = Object.entries(nested.count ?? {}).map(
			([name, where]) => [name, this.count(table, alias, name, where)] as const,
		)
		if (counts.length > 0) pairs.set('_count', object(counts))
		return object([...pairs])
	}
}

/**
 * The `id` of the first row of each `distinct` key in `read`'s order
 * (D-147), which the read then sorts and pages.
 */
function kept(
	compiler: Compiler,
	read: Read,
	distinct: readonly GroupKey[],
): Sql {
	const { filters } = compiler
	const table = compiler.catalog.table(read.model)
	const alias = filters.alias()
	const numbered = filters.alias()
	filters.tables.add(table.name)
	const keys = distinct.map((key) => compiler.key(table, alias, key))
	const order = (read.orderBy ?? [{ field: 'id', direction: 'asc' }]).map(
		(each) => sorted(compiler.key(table, alias, each), each),
	)
	const where = filters.where(read.model, alias, read.where)
	const id = filters.column(table, alias, 'id')
	const rows = sql`select row_number() over (partition by ${sql.join(keys)} order by ${sql.join(order)}) as "n", ${id} as "i" from ${sql.id(table.name)} as ${sql.id(alias)} where ${where}`
	return sql`select ${sql.id(numbered, 'i')} from (${rows}) as ${sql.id(numbered)} where ${sql.id(numbered, 'n')} = 1`
}

/**
 * `read`'s rows as one JSON array, its root rows taken from `source`, by
 * default its table, and the tables it reaches besides; a locked read locks
 * the root rows its `where` selects, in `id` order (D-99, D-133).
 */
export function compileRows(
	catalog: Catalog,
	read: Read,
	source?: Sql,
	committed = false,
): { readonly rows: Sql; readonly tables: ReadonlySet<string> } {
	const compiler = new Compiler(catalog, committed)
	const alias = compiler.filters.alias()
	const name = source ?? sql.id(catalog.table(read.model).name)
	const as = sql.id(alias)
	const table = catalog.table(read.model)
	const id = compiler.filters.column(table, alias, 'id')
	// In `id` order, so two reads of the same rows wait instead of deadlocking (D-133).
	let from = read.lock
		? sql`(select * from ${name} as ${as} where ${compiler.filters.where(read.model, alias, read.where)} order by ${id} ${locking(read.lock)}) as ${as}`
		: sql`${name} as ${as}`
	if (read.distinct !== undefined) {
		from = sql`(select * from ${name} as ${as} where ${id} in (${kept(compiler, read, read.distinct)})) as ${as}`
	}
	const rows = compiler.list(read.model, read, { from, on: sql`true` }, alias)
	return { rows, tables: compiler.filters.tables }
}

/** The statement that returns `read`'s rows as one JSON array, `rows`. */
export function compileFind(
	catalog: Catalog,
	read: Read,
	committed = false,
): Sql {
	return sql`select ${compileRows(catalog, read, undefined, committed).rows} as "rows"`
}

/** The rows `read` selects, or with `distinct` its keys (D-421), counted. */
export function compileCount(
	catalog: Catalog,
	read: CountRead,
	committed = false,
): Sql {
	const compiler = new Compiler(catalog, committed)
	const { filters } = compiler
	const alias = filters.alias()
	const table = catalog.table(read.model)
	const where = filters.where(read.model, alias, read.where)
	const rows = sql`${sql.id(table.name)} as ${sql.id(alias)} where ${where}`
	const count = sql`select cast(count(*) as integer) as "count"`
	if (read.distinct === undefined) return sql`${count} from ${rows}`
	// `select distinct` holds two `null`s the same key.
	const keys = read.distinct.map((key) => compiler.key(table, alias, key))
	const counted = sql.id(filters.alias())
	return sql`${count} from (select distinct ${sql.join(keys)} from ${rows}) as ${counted}`
}
