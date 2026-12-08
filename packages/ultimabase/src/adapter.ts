// The adapter contract (D-73): what the kernel sends a storage adapter, fully
// prepared. Names are the models' own; `dbName` says what to store them as.
import type { IndexWhere } from './adapter-indexes.ts'
import type { JsonCondition } from './adapter-json.ts'
import type { Migrations } from './adapter-migrations.ts'
import type { OneOfKey } from './adapter-one-of.ts'
import type { Logger } from './app-options.ts'
import type { Feed } from './adapter-feed.ts'

export type {
	Counted,
	Migration,
	Migrations,
	Run,
	Statement,
	Stored,
} from './adapter-migrations.ts'
export type { Changed, Feed } from './adapter-feed.ts'
export { feedFields, feedIds } from './adapter-feed.ts'
export type { OneOfKey } from './adapter-one-of.ts'
export {
	CheckFailed,
	Conflict,
	MigrationFailed,
	OutOfRange,
	RelationViolation,
	UniqueViolation,
} from './adapter-errors.ts'

export type ScalarType =
	| 'string'
	| 'number'
	| 'decimal'
	| 'boolean'
	| 'dateTime'
	| 'date'
	| 'json'
	| 'enum'

export type SchemaField =
	| {
			readonly kind: 'scalar'
			readonly name: string
			readonly type: ScalarType
			/** An `enum`'s values. */
			readonly values?: readonly string[]
			/**
			 * A list of `type`, a string, a number or an enum value: never
			 * `null`, `[]` when empty (D-120, D-127).
			 */
			readonly list: boolean
			/** The fewest and the most values a list holds (D-281). */
			readonly size?: {
				readonly min: number
				readonly max: number | undefined
			}
			/** A `number` of whole numbers from -2^31 to 2^31 - 1 (D-132). */
			readonly integer?: true
			/**
			 * A `decimal`'s digits, `scale` of them after the point; its values
			 * are strings at that scale (D-145).
			 */
			readonly precision?: number
			readonly scale?: number
			readonly optional: boolean
			/** `unique: 'insensitive'` comes as an index of its own (D-170). */
			readonly unique: boolean
			/** A `string` in its model's document, which `_search` matches (D-148). */
			readonly search?: true
			readonly dbName?: string
			/** Its default when it is a value, not a function (D-105). */
			readonly default?: unknown
	  }
	| ({
			readonly kind: 'one'
			readonly name: string
			readonly target: string
			/** One-to-one: the stored key is unique. */
			readonly unique: boolean
			readonly optional: boolean
			readonly onDelete: 'cascade' | 'restrict' | 'setNull'
			readonly dbName?: string
			/** The target's `target` field equals the row's `source` (D-220). */
			readonly within?: { readonly target: string; readonly source: string }
			/** A view, stored nowhere: the `many` whose one row it reads (D-240). */
			readonly from?: string
			/** A `oneOf` kind's key: at most one, or one, of the field's is set (D-247). */
			readonly of?: OneOfKey
	  } & (
			| {
					/** This side stores the key, one per pair (D-37). */
					readonly stored: true
					/** The target's field on the other side, absent when none (D-237). */
					readonly inverse?: string
			  }
			| { readonly stored: false; readonly inverse: string }
	  ))
	| {
			readonly kind: 'many'
			readonly name: string
			readonly target: string
			readonly inverse: string
			/** Facing a `many`: a join holding the two keys only (D-64). */
			readonly join: boolean
			/** Its reads see the rows a filter keeps; it takes no `set` (D-151). */
			readonly filtered?: true
			/** A view, read-only, on the link of the `many` it names (D-151). */
			readonly from?: string
			/** A view read as whether it keeps a row, with take 1 (D-246). */
			readonly exists?: true
			/** A view read as how many rows it keeps (D-438). */
			readonly count?: true
			/** Facing a `many`, declaring it: the `one` each pair shares (D-236). */
			readonly within?: string
			/** The other side of a `many` declared with `inverse: false` (D-248). */
			readonly hidden?: true
	  }

export type SchemaModel = {
	readonly name: string
	readonly dbName?: string
	/** `id`, `createdAt` and `updatedAt` are implicit (D-22). */
	readonly fields: readonly SchemaField[]
	readonly indexes: readonly {
		readonly fields: readonly string[]
		readonly unique: boolean
		/** Serves `contains` and `mode: 'insensitive'` (D-141). */
		readonly contains: boolean
		/** A unique index whose string and enum fields ignore case (D-170). */
		readonly mode?: 'insensitive'
		/** A unique index over the rows it selects only (D-215). */
		readonly where?: IndexWhere
	}[]
}

export type Schema = { readonly models: readonly SchemaModel[] }

/** A normalized condition on one field: no shorthand, no `undefined`. */
export type Condition = JsonCondition & {
	readonly equals?: unknown
	readonly not?: unknown
	readonly in?: readonly unknown[]
	readonly notIn?: readonly unknown[]
	readonly lt?: unknown
	readonly lte?: unknown
	readonly gt?: unknown
	readonly gte?: unknown
	readonly contains?: string
	readonly startsWith?: string
	readonly endsWith?: string
	/** The string operators ignore case (D-140). */
	readonly mode?: 'insensitive'
	/** A list holds this element (D-120, D-127). */
	readonly has?: unknown
	/** A list holds one of these elements (D-120, D-127). */
	readonly hasSome?: readonly unknown[]
	/** A list holds each of these elements (D-149). */
	readonly hasEvery?: readonly unknown[]
	/** A list is empty, or not (D-149). */
	readonly isEmpty?: boolean
	readonly is?: Filter | null
	readonly isNot?: Filter | null
	readonly some?: Filter
	readonly every?: Filter
	readonly none?: Filter
	/**
	 * Of a `many` relation, the rows this filter selects are counted, and the
	 * number operators compare the count (D-438).
	 */
	readonly count?: Filter
	/** With `count`, the keys counted, `null` one of them (D-421, D-438). */
	readonly distinct?: readonly GroupKey[]
	/**
	 * A stored `one` key names a row that the delete at this index of the
	 * write's changes removed, a change before this one (D-102).
	 */
	readonly removedBy?: number
	/**
	 * Under the key `_search`: the row's searched fields match this text, in
	 * PostgreSQL's `websearch_to_tsquery` syntax (D-148).
	 */
	readonly search?: string
}

/** A normalized `where`: `AND`, `OR` and `NOT` are lists (D-73). */
export interface Filter {
	readonly AND?: readonly Filter[]
	readonly OR?: readonly Filter[]
	readonly NOT?: readonly Filter[]
	readonly [field: string]: Condition | readonly Filter[] | undefined
}

/** A `one` relation a sort key goes through, to the rows `where` selects. */
export type Step = { readonly relation: string; readonly where?: Filter }

export type Order = {
	/** A field of the row, or of the row `through` reaches. */
	readonly field: string
	readonly direction: 'asc' | 'desc'
	/** Where `null` sorts: by default last ascending, first descending (D-149). */
	readonly nulls?: 'first' | 'last'
	/** The `one` relations followed first; an absent row sorts as `null` (D-134). */
	readonly through?: readonly Step[]
	/** `field` is a `many` relation: its rows this filter selects are counted (D-134). */
	readonly count?: Filter
	/** With `count`, the keys counted, `null` one; none counts 1 if a row is (D-438). */
	readonly distinct?: readonly GroupKey[]
	/** `field` is `_relevance`: how well the row matches this text (D-148). */
	readonly relevance?: string
}

export type Sort = Pick<Order, 'direction' | 'nulls'>

/** A relation to read with its rows; a `one` relation reads `where` only. */
export type Nested = {
	readonly where?: Filter
	/** Always ends with `id`, so the order is total. */
	readonly orderBy?: readonly Order[]
	/** A unique target the page starts at, as Prisma's `cursor`. */
	readonly cursor?: Filter
	readonly skip?: number
	/** Negative: the rows before the cursor, or the last ones. */
	readonly take?: number
	/**
	 * The system and scalar fields and the stored `one` keys the rows return,
	 * `id` always; absent, every field and each `one` key (D-136, D-184).
	 */
	readonly fields?: readonly string[]
	readonly include?: { readonly [field: string]: Nested }
	/** `many` relations to count in the row's `_count`, by filter (D-134). */
	readonly count?: { readonly [field: string]: Filter }
	/** The keys a count of `count` counts in place of its rows (D-438). */
	readonly countDistinct?: { readonly [field: string]: readonly GroupKey[] }
}

/**
 * What a locked row is read for (D-334). A row to update still takes new
 * references to it, which a row to delete waits out.
 */
export type Lock = 'update' | 'delete'

export type Read = Nested & {
	readonly model: string
	/** Locks the root rows, in `id` order, until the transaction ends (D-99, D-133). */
	readonly lock?: Lock
	/**
	 * Keeps, of the rows with the same keys, the first in `orderBy`'s order,
	 * before `skip` and `take` (D-147).
	 */
	readonly distinct?: readonly GroupKey[]
}

/** The rows `where` selects, which a count or an aggregate reads. */
type Selected = { readonly model: string; readonly where?: Filter }

/** With `distinct`, counts the keys, `null` one of them (D-421). */
export type CountRead = Selected & { readonly distinct?: readonly GroupKey[] }

/** One aggregate: `count` without a field counts the rows (D-143). */
export type Aggregate = {
	readonly operation: 'count' | 'sum' | 'avg' | 'min' | 'max'
	/** A scalar field, neither a list nor `json`. */
	readonly field?: string
}

/** A group's key: a field, or the `id` of the row `through` reaches (D-146). */
export type GroupKey = {
	readonly field: string
	readonly through?: readonly Step[]
}

/**
 * Aggregates of the rows `where` selects, one value each, in order: a count
 * is a number, the others `null` without a value (D-143). With `by`, of each
 * group of rows with the same keys; an absent row gives `null` (D-146).
 */
export type AggregateRead = Selected & {
	readonly aggregates: readonly Aggregate[]
	readonly by?: readonly GroupKey[]
	/** A position, `orderBy`'s `at` or a `having` key (D-149): keys, then aggregates. */
	readonly having?: Filter
	readonly orderBy?: readonly ({ readonly at: number } & Sort)[]
	readonly skip?: number
	readonly take?: number
}

/**
 * A stored row: system and scalar fields, and each `one` relation as its key
 * `{ id } | null`, or the included row. An included `many` is a list of rows.
 */
export type Row = { readonly id: string; readonly [field: string]: unknown }

/**
 * A number update computed on each row the write changes, `null` counting
 * as 0; an integer's division truncates toward zero (D-132).
 */
export type Arithmetic = {
	readonly operation: 'increment' | 'decrement' | 'multiply' | 'divide'
	readonly by: number
}

/**
 * A list update computed on each row the write changes (D-149): `push`
 * appends, `pushUnique` appends each element the list lacks, once, and
 * `remove` drops every occurrence.
 */
export type ListUpdate = {
	readonly operation: 'push' | 'pushUnique' | 'remove'
	readonly elements: readonly unknown[]
}

/** In a change, a stored `one` key is the target's id or `null`. */
export type Change =
	| { readonly kind: 'insert'; readonly model: string; readonly row: Row }
	| {
			readonly kind: 'update'
			readonly model: string
			readonly where: Filter
			readonly set: { readonly [field: string]: unknown }
			readonly compute?: {
				readonly [field: string]: Arithmetic | ListUpdate
			}
	  }
	| { readonly kind: 'delete'; readonly model: string; readonly where: Filter }
	| {
			readonly kind: 'link' | 'unlink'
			readonly model: string
			/** A `many` relation facing a `many`. */
			readonly field: string
			readonly id: string
			readonly targets: readonly string[]
	  }

/** A count of rows a write needs before it changes anything (D-99). */
export type Check = {
	readonly model: string
	readonly where: Filter
	readonly count: number
	/** Locks the rows it counts until the transaction ends, as `Read.lock` (D-99). */
	readonly lock?: Lock
}

/**
 * One whole write: its checks first, which write nothing when one fails,
 * then its changes, then `read`, in the same write. With `before`, the read
 * selects among the rows of its model that the write's delete removed, as
 * they were (D-102, D-104); when the write deletes none of them, among the
 * rows its first update of that model changed, as it left them (D-133).
 */
export type Write = {
	readonly checks?: readonly Check[]
	readonly changes: readonly Change[]
	readonly read?: Read
	readonly before?: boolean
}

export interface Transaction {
	find(read: Read): Promise<Row[]>
	count(read: CountRead): Promise<number>
	/**
	 * One list per group: its keys' values, then its aggregates'; without
	 * `by`, one list, even without rows (D-146).
	 */
	aggregate(read: AggregateRead): Promise<unknown[][]>
	write(write: Write): Promise<Row[]>
	/**
	 * Runs `run` after a savepoint: if it throws, the transaction rolls back
	 * to it, its writes after the savepoint undone, and goes on (D-417). An
	 * adapter without it keeps a create's unique violation an error.
	 */
	savepoint?<R>(run: () => Promise<R>): Promise<R>
	commit(): Promise<void>
	rollback(): Promise<void>
}

/** How a transaction begins (D-179). */
export type BeginOptions = { readonly isolation?: 'serializable' }

/** A storage adapter: its own slot, not a plugin (D-02, D-73). */
export interface Adapter extends Omit<
	Transaction,
	'savepoint' | 'commit' | 'rollback'
> {
	/**
	 * Connects; the kernel then syncs or checks the tables (D-105). `logger`
	 * is the kernel's, for what the adapter reports (D-140). With `feed`, each
	 * commit's changes reach it, this server's and the others' (D-154).
	 */
	start(schema: Schema, logger: Logger, feed?: Feed): Promise<void>
	stop(): Promise<void>
	/** Removes every model's rows, keeps the tables and runs no hook (D-188). */
	empty(): Promise<void>
	/**
	 * With `isolation: 'serializable'`, a serializable transaction, or a throw
	 * when the database cannot hold one (D-179).
	 */
	begin(options?: BeginOptions): Promise<Transaction>
	/** None for a database that starts empty every time, as `memory()`. */
	readonly migrations?: Migrations
}
