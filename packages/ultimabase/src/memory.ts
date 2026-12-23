// `memory()`: the in-memory adapter, for tests and examples (D-02). A write
// changes the rows in place and puts them back if it fails, so a failed write
// changes nothing; a transaction changes copies of the tables it writes, and
// holds the write lock until it ends (D-305), but for what `apart` sends
// (D-484).
import type {
	Adapter,
	Change,
	Changed,
	Feed,
	Row,
	Schema,
	Transaction,
	Write,
} from './adapter.ts'
import { feedFields, feedIds } from './adapter.ts'
import { aside } from './aside.ts'
import { Draft } from './memory-draft.ts'
import type { Fields, Store, StoredRow } from './memory-read.ts'
import { layer } from './memory-journal.ts'

/** The reads of the draft `get` gives, each a tick later, as a database's. */
function readsOf(
	get: () => Draft,
): Pick<Transaction, 'find' | 'count' | 'aggregate'> {
	const later = async <R>(read: (draft: Draft) => R): Promise<R> => {
		await Promise.resolve()
		return read(get())
	}
	return {
		find: async (read) => later((draft) => draft.find(read)),
		count: async (read) => later((draft) => draft.count(read)),
		aggregate: async (read) => later((draft) => draft.aggregate(read)),
	}
}

/**
 * `changes` as the feed gives them: one entry for the same rows' changes,
 * without the lists past its limits (D-154).
 */
function fed(changes: readonly Changed[]): Changed[] {
	type Entry = {
		readonly change: Changed
		readonly ids: string[]
		readonly pairs: (readonly [string, string])[]
		readonly keys: Map<string, (string | null)[]>
	}
	const entries = new Map<string, Entry>()
	for (const change of changes) {
		const key = JSON.stringify([
			change.kind,
			change.model,
			'field' in change ? change.field : 'fields' in change && change.fields,
		])
		const entry: Entry = entries.get(key) ?? {
			change,
			ids: [],
			pairs: [],
			keys: new Map(),
		}
		// A spread of 120000 items or more into a call overflows the stack.
		if ('field' in change) {
			for (const pair of change.pairs ?? []) entry.pairs.push(pair)
		} else {
			for (const id of change.ids ?? []) entry.ids.push(id)
		}
		if (change.kind === 'delete') {
			for (const [field, values] of Object.entries(change.keys ?? {})) {
				entry.keys.set(field, [...(entry.keys.get(field) ?? []), ...values])
			}
		}
		entries.set(key, entry)
	}
	return [...entries.values()].map(({ change, ids, pairs, keys }): Changed => {
		if ('field' in change) {
			const { kind, model, field } = change
			const listed = pairs.length > feedIds ? {} : { pairs }
			return { kind, model, field, ...listed }
		}
		const listed = ids.length > feedIds ? undefined : ids
		if (change.kind === 'delete') {
			const { kind, model } = change
			if (listed === undefined) return { kind, model }
			const keyed = keys.size > 0 && { keys: Object.fromEntries(keys) }
			return { kind, model, ids: listed, ...keyed }
		}
		const { kind, model, fields } = change
		const some =
			fields !== undefined && JSON.stringify(fields).length <= feedFields
		return {
			kind,
			model,
			...(listed && { ids: listed }),
			...(some ? { fields } : {}),
		}
	})
}

/** The in-memory adapter (D-02); its state lives as long as the value. */
export function memory(): Adapter {
	let schema: Schema | undefined
	let fields: Fields = new Map()
	let store: Store = { tables: new Map(), joins: new Map() }
	let lock: Promise<void> = Promise.resolve()
	let feed: Feed | undefined
	/** The open transaction's layers, its savepoints' last. */
	let holding: Store[] | undefined

	// After the commit, as a database's notifications come.
	const deliver = (changes: readonly Changed[]): void => {
		const to = feed
		if (to === undefined || changes.length === 0) return
		setImmediate(() => to.changed(fed(changes)))
	}

	const draft = (from: Store): Draft => {
		if (schema === undefined) throw new Error('memory() is not started.')
		return new Draft(from, fields, schema)
	}
	// Writes queue behind each other and behind an open transaction.
	const acquire = async (): Promise<() => void> => {
		const previous = lock
		const { promise, resolve } = Promise.withResolvers<void>()
		lock = promise
		await previous
		return resolve
	}
	/**
	 * Writes in the store while a transaction is open, and in its layers, which
	 * its commit makes the store (D-484). The last layer goes first: each shares
	 * the tables it has not changed with the one before it.
	 */
	const besides = (write: Write, layers: readonly Store[]): Row[] => {
		const done: Draft[] = []
		try {
			for (const each of layers.toReversed()) {
				const writing = draft(each)
				writing.write({ changes: write.changes })
				done.push(writing)
			}
			const writing = draft(store)
			const rows = writing.write(write)
			deliver(writing.changed)
			return rows
		} catch (error) {
			for (const each of done) each.journal.undo()
			throw error
		}
	}
	/** Whether this query must not wait for the open transaction. */
	const isAside = () => aside.getStore() === true && holding !== undefined

	return {
		start: async (started, _logger, given) => {
			schema = started
			feed = given
			fields = new Map(
				started.models.map((model) => [
					model.name,
					new Map(model.fields.map((field) => [field.name, field])),
				]),
			)
			store = {
				tables: new Map(
					started.models.map((model) => [
						model.name,
						new Map<string, StoredRow>(),
					]),
				),
				joins: new Map(),
			}
			await Promise.resolve()
		},
		stop: async () => {
			await lock
		},
		empty: async () => {
			const release = await acquire()
			const names = [...store.tables.keys()]
			store = {
				tables: new Map(
					names.map((name) => [name, new Map<string, StoredRow>()]),
				),
				joins: new Map(),
			}
			release()
		},
		...readsOf(() => draft(store)),
		write: async (write) => {
			if (isAside()) {
				await Promise.resolve()
				return besides(write, holding ?? [])
			}
			const release = await acquire()
			try {
				const writing = draft(store)
				const rows = writing.write(write)
				deliver(writing.changed)
				return rows
			} finally {
				release()
			}
		},
		begin: async (): Promise<Transaction> => {
			// Apart from the open one, it writes in the store when it commits.
			const apart = isAside()
			const release = apart ? () => undefined : await acquire()
			const layers = [layer(store)]
			if (!apart) holding = layers
			const changed: Changed[] = []
			const changes: Change[] = []
			let open = true
			const active = (): Draft => {
				const last = layers.at(-1)
				if (!open || last === undefined) {
					throw new Error('The transaction has ended.')
				}
				return draft(last)
			}
			const end = (): void => {
				open = false
				if (!apart) holding = undefined
				release()
			}
			return {
				...readsOf(active),
				write: async (write) => {
					await Promise.resolve()
					// A failed write leaves the transaction as it was.
					const writing = active()
					const rows = writing.write(write)
					for (const each of writing.changed) changed.push(each)
					if (apart) for (const each of write.changes) changes.push(each)
					return rows
				},
				// A layer over the transaction's tables, kept or dropped (D-417).
				savepoint: async (run) => {
					active()
					const at = layers.length
					const [saved = store] = layers.slice(-1)
					const marks = [changed.length, changes.length] as const
					const next = layer(saved)
					layers.push(next)
					try {
						const result = await run()
						const copied = [...(saved.copied ?? []), ...(next.copied ?? [])]
						layers.splice(at - 1, 2, { ...next, copied: new Set(copied) })
						return result
					} catch (error) {
						layers.length = at
						;[changed.length, changes.length] = marks
						throw error
					}
				},
				commit: async () => {
					active()
					if (apart) {
						besides({ changes }, holding ?? [])
						end()
					} else {
						// Now the store, changed in place by the writes after it.
						const [{ tables, joins } = store] = layers
						store = { tables, joins }
						end()
						deliver(changed)
					}
					await Promise.resolve()
				},
				rollback: async () => {
					active()
					end()
					await Promise.resolve()
				},
			}
		},
	}
}
