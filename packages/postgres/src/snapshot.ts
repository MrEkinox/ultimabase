// What PostgreSQL makes of the models (D-98, D-105): every table with its
// columns, keys, checks, indexes and foreign keys, as JSON that `plan`
// compares and that a database or `migrations/schema.json` keeps.
import type { ScalarType, SchemaField } from 'ultimabase'
import type { Check } from './check.ts'
import type { Catalog, Table } from './names.ts'
import { constraint } from './names.ts'
import { kindChecks } from './snapshot-kinds.ts'
import { Refused } from 'ultimabase'

/** `field` is the model's name for it, which messages use. */
export type Column = {
	readonly field: string
	readonly type: string
	readonly nullable: boolean
}

/**
 * `within` pairs a second column with the target's, absent when none
 * (D-220); `follows` moves it with the target's, as a join's (D-236).
 */
export type ForeignKey = {
	readonly column: string
	readonly table: string
	readonly cascade: boolean
	readonly within?: { readonly column: string; readonly target: string }
	readonly follows?: true
}

/**
 * `model` is the model's name, or `Book.tags` for a join table. Constraints
 * and indexes are keyed by name, columns in table order.
 */
export type TableSnapshot = {
	readonly model: string
	readonly columns: { readonly [name: string]: Column }
	readonly primaryKey: { readonly name: string; readonly columns: string[] }
	readonly uniques: { readonly [name: string]: string[] }
	readonly checks: { readonly [name: string]: Check }
	readonly indexes: { readonly [name: string]: string[] }
	/** A `contains` index's name → its column (D-141). */
	readonly trigrams: { readonly [name: string]: string }
	readonly foreignKeys: { readonly [name: string]: ForeignKey }
	/** The `_search` column, from these columns, and its GIN index (D-148). */
	readonly search: Search | null
	/** The case-insensitive keys' columns, absent when none (D-170). */
	readonly lowerUniques?: { readonly [name: string]: string[] }
	/** The partial keys, absent when none (D-215). */
	readonly partialUniques?: { readonly [name: string]: PartialUnique }
	/** The keys whose missing values are equal, absent when none (D-450). */
	readonly equalUniques?: { readonly [name: string]: EqualUnique }
}

/** A partial key: its columns, lowered or not, and the rows it keeps. */
export type PartialUnique = {
	readonly columns: string[]
	readonly where: string
	readonly lower?: true
}

/** A key whose missing values are equal: a partial key's, `where` optional. */
export type EqualUnique = Omit<PartialUnique, 'where'> & {
	readonly where?: string
}

export type Search = {
	readonly index: string
	readonly language: string
	readonly columns: string[]
}

export type Snapshot = {
	readonly postgres: 1
	readonly tables: { readonly [name: string]: TableSnapshot }
}

const types: { readonly [type in ScalarType]: string } = {
	string: 'text collate "C"',
	number: 'double precision',
	decimal: 'numeric',
	boolean: 'boolean',
	dateTime: 'timestamptz',
	date: 'date',
	json: 'jsonb',
	enum: 'text collate "C"',
}

/** A list's column: an enum's is text, as its single values (D-98, D-127). */
const lists: { readonly [type in ScalarType]?: string } = {
	string: 'text[]',
	number: 'double precision[]',
	enum: 'text[]',
}

type Building = {
	model: string
	columns: Record<string, Column>
	primaryKey: { name: string; columns: string[] }
	uniques: Record<string, string[]>
	checks: Record<string, Check>
	indexes: Record<string, string[]>
	trigrams: Record<string, string>
	foreignKeys: Record<string, ForeignKey>
	search: Search | null
	lowerUniques?: Record<string, string[]>
	partialUniques?: Record<string, PartialUnique>
	equalUniques?: Record<string, EqualUnique>
}

type Claim = (name: string, what: string) => string

/** Refuses two things stored under one name (D-98). */
function claimer(): Claim {
	const owners = new Map<string, string>()
	return (name, what) => {
		const prior = owners.get(name)
		if (prior !== undefined) {
			throw new Refused(`${prior} and ${what} are both stored as "${name}".`)
		}
		owners.set(name, what)
		return name
	}
}

/** Tables, keys and indexes share a schema's names; columns, a table's. */
type Claims = { readonly schema: Claim; readonly columns: Claim }

function empty(
	claims: Claims,
	model: string,
	table: string,
	keys: string[],
): Building {
	const name = claims.schema(constraint(`${table}_pkey`), `the key of ${model}`)
	return {
		model,
		columns: {},
		primaryKey: { name, columns: keys },
		uniques: {},
		checks: {},
		indexes: {},
		trigrams: {},
		foreignKeys: {},
		search: null,
	}
}

function index(
	claims: Claims,
	building: Building,
	table: string,
	columns: string[],
	what: string,
): void {
	const name = constraint(`${table}_${columns.join('_')}_idx`)
	building.indexes[claims.schema(name, `the index on ${what}`)] = columns
}

function field(
	catalog: Catalog,
	claims: Claims,
	table: Table,
	building: Building,
	given: SchemaField,
	led: ReadonlySet<string>,
): void {
	if (given.kind === 'many' || (given.kind === 'one' && !given.stored)) return
	const what = `${table.model.name}.${given.name}`
	const column = claims.columns(catalog.column(table, given.name), what)
	const type =
		given.kind === 'one'
			? 'uuid'
			: given.integer === true
				? `integer${given.list ? '[]' : ''}`
				: given.type === 'decimal'
					? `numeric(${given.precision},${given.scale})`
					: ((given.list ? lists[given.type] : undefined) ?? types[given.type])
	building.columns[column] = {
		field: given.name,
		type,
		nullable: given.optional,
	}
	if (given.kind === 'scalar' && given.type === 'enum') {
		const name = constraint(`${table.name}_${column}_check`)
		building.checks[claims.schema(name, `the check on ${what}`)] = {
			column,
			values: [...(given.values ?? [])],
			...(given.list ? { list: true as const } : {}),
		}
	}
	if (given.kind === 'scalar' && given.size !== undefined) {
		const { min, max } = given.size
		const name = constraint(`${table.name}_${column}_size_check`)
		building.checks[claims.schema(name, `the size check on ${what}`)] = {
			column,
			min,
			...(max === undefined ? {} : { max }),
		}
	}
	if (given.kind !== 'one') return
	const key = constraint(`${table.name}_${column}_fkey`)
	building.foreignKeys[claims.schema(key, `the foreign key of ${what}`)] = {
		column,
		table: catalog.table(given.target).name,
		cascade: false,
	}
	// A key or an index that starts with the column serves it (D-234).
	if (!given.unique && !led.has(given.name)) {
		index(claims, building, table.name, [column], what)
	}
	if (given.within === undefined) return
	const name = constraint(`${table.name}_${column}_within_fkey`)
	const target = catalog.table(given.target)
	const { source } = given.within
	const parent = catalog.column(table, source)
	building.foreignKeys[claims.schema(name, `the within key of ${what}`)] = {
		column,
		table: target.name,
		cascade: false,
		within: {
			column: parent,
			target: catalog.column(target, given.within.target),
		},
	}
	// The key skips a row whose parent is unset: a check refuses its target.
	const optional = table.model.fields.some(
		(each) => each.name === source && each.kind === 'one' && each.optional,
	)
	if (!optional) return
	const check = constraint(`${table.name}_${column}_within_check`)
	building.checks[claims.schema(check, `the within check of ${what}`)] = {
		column,
		parent,
	}
}

/**
 * Each model's fields a `within` relation keeps its rows within (D-220), on
 * both sides of a many-to-many's (D-236).
 */
function parentsOf(catalog: Catalog): Map<string, Set<string>> {
	const parents = new Map<string, Set<string>>()
	const keep = (model: string, name: string) =>
		parents.set(model, (parents.get(model) ?? new Set()).add(name))
	for (const table of catalog.tables.values()) {
		for (const given of table.model.fields) {
			if (given.kind === 'one' && given.within !== undefined) {
				keep(given.target, given.within.target)
			} else if (given.kind === 'many' && given.within !== undefined) {
				keep(table.model.name, given.within)
				keep(given.target, given.within)
			}
		}
	}
	return parents
}

/** The first field of each of the model's keys and indexes, not partial. */
function leading(table: Table): Set<string> {
	const indexes = table.model.indexes.filter(
		({ unique, contains, where }) =>
			!unique && !contains && where === undefined,
	)
	const keys = table.uniques.filter(({ where }) => where === undefined)
	return new Set([...keys, ...indexes].flatMap(({ fields }) => fields[0] ?? []))
}

/** The fields of a key or an index, as `Thing(a, b)`. */
const on = (model: string, fields: readonly string[]) =>
	`${model}(${fields.join(', ')})`

/** The snapshot of the catalog's tables, join tables last. */
export function snapshotOf(catalog: Catalog): Snapshot {
	const tables: Record<string, Building> = {}
	const schema = claimer()
	const parents = parentsOf(catalog)
	for (const table of catalog.tables.values()) {
		const model = table.model.name
		const claims = { schema, columns: claimer() }
		schema(table.name, `the table of ${model}`)
		const building = empty(claims, model, table.name, ['id'])
		for (const [column, name, type] of [
			['id', 'id', 'uuid'],
			['created_at', 'createdAt', 'timestamptz'],
			['updated_at', 'updatedAt', 'timestamptz'],
		] as const) {
			claims.columns(column, `${model}.${name}`)
			building.columns[column] = { field: name, type, nullable: false }
		}
		const led = leading(table)
		for (const given of table.model.fields) {
			field(catalog, claims, table, building, given, led)
		}
		for (const { name, what, check } of kindChecks(catalog, table)) {
			building.checks[claims.schema(name, what)] = check
		}
		const [, ...uniques] = table.uniques
		for (const { name, fields, lower, where, equal } of uniques) {
			const key = `unique key on ${on(model, fields)}`
			const columns = fields.map((given) => catalog.column(table, given))
			if (equal === true) {
				const claimed = schema(name, `the ${key}, nulls equal`)
				;(building.equalUniques ??= {})[claimed] = {
					columns,
					...(where === undefined ? {} : { where }),
					...(lower === undefined ? {} : { lower }),
				}
			} else if (where !== undefined) {
				const claimed = schema(name, `the partial ${key}`)
				;(building.partialUniques ??= {})[claimed] = {
					columns,
					where,
					...(lower === undefined ? {} : { lower }),
				}
			} else if (lower === undefined) {
				building.uniques[schema(name, `the ${key}`)] = columns
			} else {
				const claimed = schema(name, `the case-insensitive ${key}`)
				;(building.lowerUniques ??= {})[claimed] = columns
			}
		}
		// The key a `within` relation's foreign key references.
		for (const parent of parents.get(model) ?? []) {
			const column = catalog.column(table, parent)
			const name = constraint(`${table.name}_id_${column}_key`)
			const what = `the unique key on ${on(model, ['id', parent])}`
			building.uniques[schema(name, what)] = ['id', column]
		}
		for (const { fields, unique, contains } of table.model.indexes) {
			if (unique) continue
			if (contains) {
				const [column = ''] = fields.map((name) => catalog.column(table, name))
				const name = constraint(`${table.name}_${column}_trgm`)
				const what = `the contains index on ${on(model, fields)}`
				building.trigrams[schema(name, what)] = column
				continue
			}
			const columns = fields.map((name) => catalog.column(table, name))
			index(claims, building, table.name, columns, on(model, fields))
		}
		const searched = table.model.fields.flatMap((given) =>
			given.kind === 'scalar' && given.search === true
				? [catalog.column(table, given.name)]
				: [],
		)
		if (searched.length > 0) {
			claims.columns('_search', `the search of ${model}`)
			const name = constraint(`${table.name}__search_idx`)
			building.search = {
				index: schema(name, `the search index of ${model}`),
				language: catalog.language,
				columns: searched,
			}
		}
		tables[table.name] = building
	}
	for (const [side, join] of catalog.joins) {
		// Both sides of a relation share its table.
		if (side !== join.relation) continue
		const claims = { schema, columns: claimer() }
		schema(join.table, `the join table of ${side}`)
		const building = empty(claims, side, join.table, [join.self, join.other])
		const { within } = join
		const columns = [join.self, join.other]
		const named = columns.map((column) => [column, column] as const)
		for (const [column, name] of within
			? [...named, [within.column, within.field] as const]
			: named) {
			claims.columns(column, `the column ${column} of ${side}`)
			building.columns[column] = { field: name, type: 'uuid', nullable: false }
		}
		for (const [column, table, end] of [
			[join.self, join.owner, 'owner'],
			[join.other, join.target, 'target'],
		] as const) {
			const key = constraint(`${join.table}_${column}_fkey`)
			building.foreignKeys[schema(key, `the foreign key of ${side}`)] = {
				column,
				table,
				cascade: true,
			}
			if (within === undefined) continue
			// Each side's row and the link share a parent; a row moved carries
			// its links (D-236).
			const name = constraint(`${join.table}_${column}_within_fkey`)
			building.foreignKeys[schema(name, `the within key of ${side}`)] = {
				column,
				table,
				cascade: false,
				within: { column: within.column, target: within[end] },
				follows: true,
			}
		}
		index(claims, building, join.table, [join.other], side)
		tables[join.table] = building
	}
	return { postgres: 1, tables }
}
