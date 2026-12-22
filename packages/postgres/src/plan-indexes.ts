// The indexes a plan drops and creates: B-tree, GIN on a list (D-120),
// trigram for `contains` (D-141), the `_search` column with its GIN index
// (D-148), and the unique indexes of case-insensitive keys (D-170), of
// partial ones (D-215) and of those whose missing values are equal (D-450).
import { literal } from './fills.ts'
import type { Emit, Named } from './plan-parts.ts'
import { added, changed, fields, id, keyOf, list, same } from './plan-parts.ts'
import type { TableSnapshot } from './snapshot.ts'

/** An index, by GIN on a list (D-120, D-127): its column's type decides. */
type Index = { readonly columns: string[]; readonly gin: boolean }

const indexesOf = (table: TableSnapshot | undefined): Named<Index> =>
	Object.fromEntries(
		Object.entries(table?.indexes ?? {}).map(([key, columns]) => [
			key,
			{
				columns,
				gin: columns.some(
					(name) => table?.columns[name]?.type.endsWith('[]') === true,
				),
			},
		]),
	)

/**
 * A case-insensitive key's columns, a text one lowered under the database's
 * collation, as an insensitive equality reads it (D-170).
 */
const lowered = (table: TableSnapshot | undefined, columns: string[]) =>
	columns.map((column) =>
		table?.columns[column]?.type === 'text collate "C"'
			? `lower(${id(column)} collate "default")`
			: id(column),
	)

const lowersOf = (table: TableSnapshot | undefined): Named<string[]> =>
	Object.fromEntries(
		Object.entries(table?.lowerUniques ?? {}).map(([key, columns]) => [
			key,
			lowered(table, columns),
		]),
	)

/**
 * A conditional key as its index reads it, and the columns its condition names
 * with their types: it holds their type's equality, so a new type needs a new
 * index even when the text stays the same (D-490).
 */
type Conditional = { readonly indexed: string; readonly types: string[] }

const typesIn = (table: TableSnapshot | undefined, where = ''): string[] =>
	Object.entries(table?.columns ?? {})
		.flatMap(([column, { type }]) =>
			where.includes(id(column)) ? [`${column} ${type}`] : [],
		)
		// The stored snapshot's keys come back in another order.
		.toSorted()

/** A partial key's indexed columns and predicate, as its index reads them (D-215). */
const partialsOf = (table: TableSnapshot | undefined): Named<Conditional> =>
	Object.fromEntries(
		Object.entries(table?.partialUniques ?? {}).map(
			([key, { columns, where, lower }]) => [
				key,
				{
					indexed: `(${lower ? lowered(table, columns).join(', ') : list(columns)}) where ${where}`,
					types: typesIn(table, where),
				},
			],
		),
	)

/** A key's indexed columns, whose missing values are equal (D-450). */
const equalsOf = (table: TableSnapshot | undefined): Named<Conditional> =>
	Object.fromEntries(
		Object.entries(table?.equalUniques ?? {}).map(
			([key, { columns, where, lower }]) => [
				key,
				{
					indexed: `(${lower ? lowered(table, columns).join(', ') : list(columns)}) nulls not distinct${where === undefined ? '' : ` where ${where}`}`,
					types: typesIn(table, where),
				},
			],
		),
	)

/** Drops the indexes of `from` that `to` changes. */
export function dropIndexes(
	name: string,
	from: TableSnapshot,
	to: TableSnapshot,
	emit: Emit,
): void {
	for (const [key, { columns }] of changed(indexesOf(from), indexesOf(to))) {
		emit(
			`drop index ${id(key)}`,
			`dropped the index on ${fields(from, columns)}`,
		)
	}
	for (const [key, column] of changed(from.trigrams, to.trigrams)) {
		emit(
			`drop index ${id(key)}`,
			`dropped the contains index on ${fields(from, [column])}`,
		)
	}
	for (const [key] of changed(lowersOf(from), lowersOf(to))) {
		const columns = from.lowerUniques?.[key] ?? []
		emit(
			`drop index ${id(key)}`,
			`dropped the case-insensitive unique key on ${fields(from, columns)}`,
		)
	}
	for (const [key] of changed(partialsOf(from), partialsOf(to))) {
		const columns = from.partialUniques?.[key]?.columns ?? []
		emit(
			`drop index ${id(key)}`,
			`dropped the partial unique key on ${fields(from, columns)}`,
		)
	}
	for (const [key] of changed(equalsOf(from), equalsOf(to))) {
		const columns = from.equalUniques?.[key]?.columns ?? []
		emit(
			`drop index ${id(key)}`,
			`dropped the unique key whose missing values are equal on ${fields(from, columns)}`,
		)
	}
	// A generated column holds nothing of its own: a change makes it again.
	if (from.search !== null && !same(from.search, to.search)) {
		emit(
			`alter table ${id(name)} drop column "_search"`,
			`dropped the search on ${fields(from, from.search.columns)}`,
		)
	}
}

/** Whether `to` adds a trigram index `from` lacks. */
export const addsTrigrams = (
	from: TableSnapshot | undefined,
	to: TableSnapshot,
): boolean => added(from?.trigrams ?? {}, to.trigrams).length > 0

/**
 * Creates the indexes `table` adds to `was`. A trigram index reads the
 * column under the database's collation, as `contains` does (D-141).
 */
export function addIndexes(
	name: string,
	was: TableSnapshot | undefined,
	table: TableSnapshot,
	emit: Emit,
	early: Emit,
): void {
	const kept = (column: string) =>
		was?.columns[column]?.type === table.columns[column]?.type
	const rewritten = Object.keys(was?.columns ?? {}).some(
		(column) => table.columns[column] !== undefined && !kept(column),
	)
	for (const [key, { columns, gin }] of added(
		indexesOf(was),
		indexesOf(table),
	)) {
		const put = !rewritten && columns.every(kept) ? early : emit
		put(
			`create index ${id(key)} on ${id(name)}${gin ? ' using gin' : ''} (${list(columns)})`,
			`indexed ${fields(table, columns)}`,
		)
	}
	for (const [key, column] of added(was?.trigrams ?? {}, table.trigrams)) {
		emit(
			`create index ${id(key)} on ${id(name)} using gin ((${id(column)} collate "default") gin_trgm_ops)`,
			`indexed ${fields(table, [column])} for contains`,
		)
	}
	for (const [key, lower] of added(lowersOf(was), lowersOf(table))) {
		const columns = table.lowerUniques?.[key] ?? []
		emit(
			`create unique index ${id(key)} on ${id(name)} (${lower.join(', ')})`,
			`added a case-insensitive unique key on ${fields(table, columns)}`,
			was === undefined
				? {}
				: {
						tries: `a case-insensitive unique key on ${keyOf(table, columns)} fails when two rows share a value regardless of case`,
					},
		)
	}
	for (const [key, { indexed }] of added(partialsOf(was), partialsOf(table))) {
		const columns = table.partialUniques?.[key]?.columns ?? []
		emit(
			`create unique index ${id(key)} on ${id(name)} ${indexed}`,
			`added a partial unique key on ${fields(table, columns)}`,
			was === undefined
				? {}
				: {
						tries: `a partial unique key on ${keyOf(table, columns)} fails when two rows it keeps share a value`,
					},
		)
	}
	for (const [key, { indexed }] of added(equalsOf(was), equalsOf(table))) {
		const columns = table.equalUniques?.[key]?.columns ?? []
		emit(
			`create unique index ${id(key)} on ${id(name)} ${indexed}`,
			`added a unique key whose missing values are equal on ${fields(table, columns)}`,
			was === undefined
				? {}
				: {
						tries: `a unique key on ${keyOf(table, columns)} whose missing values are equal fails when two rows share its values, missing ones included`,
					},
		)
	}
	const { search } = table
	if (search === null || (was !== undefined && same(was.search, search))) {
		return
	}
	const text = search.columns
		.map((column) => `coalesce(${id(column)}, '')`)
		.join(` || ' ' || `)
	const searched = fields(table, search.columns)
	emit(
		`alter table ${id(name)} add column "_search" tsvector generated always as (to_tsvector(${literal(search.language)}::regconfig, ${text})) stored`,
		`added the search on ${searched}`,
	)
	emit(
		`create index ${id(search.index)} on ${id(name)} using gin ("_search")`,
		`indexed the search on ${searched}`,
	)
}
