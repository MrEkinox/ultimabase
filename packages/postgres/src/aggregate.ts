// An aggregate as one statement (D-143), in groups (D-146): an inner select
// gives each row's keys and aggregated columns, the outer one groups, keeps
// those `having` passes (D-149), sorts and pages them. Each group's values
// are a jsonb array: a sum and an average as float8, a date in UTC as a read
// returns it, a decimal as text, exact (D-145). A date or an instant key is
// the start of its unit (D-448); a first or a last value is its row's in the
// rows' order inside the group (D-449).
import type { QueryExecutorProvider } from 'kysely'
import { sql } from './text.ts'
import type { Aggregate, AggregateRead, Filter, GroupKey } from 'ultimabase'
import type { Sql } from './filter.ts'
import { all, any, isFilters } from './filter.ts'
import type { Catalog, Kind, Table } from './names.ts'
import { aggregated, valueKind } from './keys.ts'
import { Compiler, sorted } from './read.ts'
import { unknownZone, zoneNamed } from './zones.ts'

/** A value as jsonb keeps it: a decimal as text, a date in UTC. */
function shown(kind: Kind | undefined, item: Sql): Sql {
	if (kind === 'decimal') return sql`cast(${item} as text)`
	return kind === 'dateTime' ? sql`(${item} at time zone 'UTC')` : item
}

/** The aggregate of `column`, as PostgreSQL computes it. */
function computed(
	each: Aggregate,
	column: Sql,
	kind?: Kind,
	within?: Sql,
): Sql {
	if (each.field === undefined) return sql`count(*)`
	return aggregated(each.operation, column, kind, within)
}

/** The aggregate as jsonb keeps it; a sum and an average as float8. */
function value(
	kind: Kind | undefined,
	asked: Aggregate,
	column: Sql,
	within?: Sql,
): Sql {
	const result = computed(asked, column, kind, within)
	const { operation, field } = asked
	if (field === undefined || operation === 'count') return result
	if (kind === 'decimal' && operation !== 'avg') return shown(kind, result)
	if (operation === 'sum' || operation === 'avg') {
		return sql`cast(${result} as float8)`
	}
	return shown(kind, result)
}

/** The kind of a key's value: its field's, on the model `through` reaches. */
function kindOf(catalog: Catalog, table: Table, key: GroupKey): Kind {
	let at = table
	for (const step of key.through ?? []) {
		const field = at.fields.get(step.relation)
		if (field === undefined || field.kind === 'scalar') {
			throw new Error(`${at.model.name}.${step.relation} is not a relation.`)
		}
		at = catalog.table(field.target)
	}
	return catalog.kind(at, key.field)
}

/** Each aggregate's kind, `undefined` for a count of rows. */
function kinds(
	catalog: Catalog,
	table: Table,
	read: AggregateRead,
): (Kind | undefined)[] {
	return read.aggregates.map(({ field }) =>
		field === undefined ? undefined : catalog.kind(table, field),
	)
}

export function compileAggregate(
	catalog: Catalog,
	read: AggregateRead,
	committed = false,
): Sql {
	const compiler = new Compiler(catalog, committed)
	const { filters } = compiler
	const alias = filters.alias()
	const grouped = filters.alias()
	const table = catalog.table(read.model)
	const by = read.by ?? []
	const keyed = (key: GroupKey): Sql => {
		if (key.truncate === undefined) return compiler.key(table, alias, key)
		const { unit, timeZone } = key.truncate
		const column = filters.column(table, alias, key.field)
		return timeZone === undefined
			? sql`cast(date_trunc(${unit}, cast(${column} as timestamp)) as date)`
			: sql`date_trunc(${unit}, ${column}, ${zoneNamed(timeZone)})`
	}
	const { within } = read
	const inner = [
		...by.map((key, at) => sql`${keyed(key)} as ${sql.id(`k${at}`)}`),
		...read.aggregates.flatMap(({ field }, at) =>
			field === undefined
				? []
				: [sql`${filters.column(table, alias, field)} as ${sql.id(`c${at}`)}`],
		),
		...(within === undefined
			? []
			: [
					sql`${filters.column(table, alias, within.field)} as "o"`,
					sql`${filters.column(table, alias, 'id')} as "i"`,
				]),
	]
	const order =
		within &&
		sql`${sorted(sql.id(grouped, 'o'), within)}, ${sql.id(grouped, 'i')} asc`
	const keys = by.map((_, at) => sql.id(grouped, `k${at}`))
	const types = kinds(catalog, table, read)
	const aggregates = read.aggregates.map((each, at) => {
		const column = sql.id(grouped, `c${at}`)
		return { kind: types[at], each, column }
	})
	const values = [
		...by.map((key, at) =>
			shown(kindOf(catalog, table, key), sql.id(grouped, `k${at}`)),
		),
		...aggregates.map(({ kind, each, column }) =>
			value(kind, each, column, order),
		),
	]
	// PostgreSQL takes at most 100 arguments per call.
	const arrays: Sql[] = []
	for (let at = 0; at < values.length; at += 100) {
		arrays.push(sql`jsonb_build_array(${sql.join(values.slice(at, at + 100))})`)
	}
	const where = filters.where(read.model, alias, read.where)
	const rows = sql`(select ${sql.join([sql`1`, ...inner])} from ${sql.id(table.name)} as ${sql.id(alias)} where ${where}) as ${sql.id(grouped)}`
	const group = by.length === 0 ? sql`` : sql` group by ${sql.join(keys)}`
	// A key or an aggregate, by its position.
	const at = (index: number): { readonly item: Sql; readonly kind: Kind } => {
		const found = aggregates[index - by.length]
		const key = by[index]
		if (found === undefined) {
			if (key === undefined) throw new Error(`No value at ${index}.`)
			const kind = kindOf(catalog, table, key)
			return { item: sql.id(grouped, `k${index}`), kind }
		}
		const kind = valueKind(found.each.operation, found.kind)
		const item = computed(found.each, found.column, found.kind, order)
		return { item, kind }
	}
	const kept = (filter: Filter): Sql =>
		all(Object.entries(filter).map(([key, part]) => condition(key, part)))
	function condition(key: string, part: Filter[string]): Sql {
		if (part === undefined) return sql`true`
		if (!isFilters(part)) {
			const { item, kind } = at(Number(key))
			return filters.compare(item, kind, part)
		}
		const list = part.map((each) => kept(each))
		if (key === 'AND') return all(list)
		if (key === 'OR') return any(list)
		return all(list.map((each) => sql`(not ${each})`))
	}
	const having =
		read.having === undefined ? sql`` : sql` having ${kept(read.having)}`
	const sorts = (read.orderBy ?? []).map((each) =>
		sorted(at(each.at).item, each),
	)
	const ordered = sorts.length === 0 ? sql`` : sql` order by ${sql.join(sorts)}`
	const limit = read.take === undefined ? sql`` : sql` limit ${read.take}`
	const offset = read.skip === undefined ? sql`` : sql` offset ${read.skip}`
	return sql`select ${sql.join(arrays, sql` || `)} as "values" from ${rows}${group}${having}${ordered}${limit}${offset}`
}

/** Each group's values, a date back as a `Date`. */
export async function aggregate(
	catalog: Catalog,
	db: QueryExecutorProvider,
	read: AggregateRead,
	committed = false,
): Promise<unknown[][]> {
	const zone = read.by?.find((key) => key.truncate?.timeZone)?.truncate
		?.timeZone
	const { rows } = await compileAggregate(catalog, read, committed)
		.execute(db)
		.catch((error: unknown) => {
			throw zone === undefined ? error : unknownZone(error, zone)
		})
	const table = catalog.table(read.model)
	const by = read.by ?? []
	const types = [
		...by.map((key) => kindOf(catalog, table, key)),
		...kinds(catalog, table, read),
	]
	return rows.map((row) => {
		const values: unknown =
			typeof row === 'object' && row !== null
				? Reflect.get(row, 'values')
				: undefined
		if (!Array.isArray(values)) throw new Error('The values are not a list.')
		return types.map((kind, index): unknown => {
			const item: unknown = values[index]
			return typeof item === 'string' && kind === 'dateTime'
				? new Date(`${item}Z`)
				: item
		})
	})
}
