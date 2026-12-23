// Transactions (D-36, D-88): `AsyncLocalStorage` carries the open one, so a
// hook's queries join it without a `tx` argument.
import { AsyncLocalStorage } from 'node:async_hooks'
import { setTimeout } from 'node:timers/promises'
import type {
	Adapter,
	BeginOptions,
	Row,
	Transaction,
	Write,
} from './adapter.ts'
import { Conflict, RelationViolation } from './adapter.ts'
import { aside } from './aside.ts'
import { PublicError } from './errors.ts'
import { decoded } from './field-codec.ts'
import { recordCount, recordFind } from './recorder.ts'
import type { Running } from './running.ts'
import { current } from './running.ts'
import type { Touched } from './sizes.ts'
import { bounded, checkSizes, touch } from './sizes.ts'
import { refused } from './write-target.ts'
import { readsOver, stopSharing } from './live-shared.ts'
import { committed } from './traced.ts'
import type { Section } from './section.ts'
import { stated } from './section.ts'

/** What a query reads and writes through. */
export type Store = Pick<
	Transaction,
	'find' | 'count' | 'aggregate' | 'write'
> & {
	/**
	 * The write's changes when nothing follows them: alone, they need no
	 * transaction (D-99).
	 */
	readonly last: Transaction['write']
}

/** A `*Commit` hook, run once the transaction commits (D-15). */
export type Commit = () => Promise<void>

export type Open = {
	readonly app: Running
	/** Begun by the first query (D-99). */
	tx: Promise<Transaction> | undefined
	readonly commits: Commit[]
	/** The first query that failed in it (D-36). */
	failure: { readonly error: unknown } | undefined
	/** Run again on a conflict (D-179). */
	readonly serializable: boolean
	/** The attempt before conflicted on a raced create: it runs as is (D-417). */
	readonly raced: boolean
	/** Opened for one statement, which runs again whole on a race (D-417). */
	readonly owner: boolean
	/** Its queries still running: it ends once they settle (D-208). */
	readonly pending: Set<Promise<unknown>>
	/** The parents of a bounded `many` its writes touched (D-242). */
	readonly touched: Touched
	/** Its writes and own statements so far: rows read before may be stale (D-329). */
	writes: number
	/** Each model's last write in it, as `writes` counted it; `*`, its own statements' (D-426). */
	readonly wrote: Map<string, number>
	/** Its runs that may race on a unique index, running (D-417). */
	readonly sections: Set<Section>
	/** The savepoints its runs took (D-417). */
	savepoints: number
	/** Its queries settled: a later one is refused (D-477). */
	ended: boolean
}

/** A serializable transaction's attempts before `CONFLICT` (D-183). */
const attempts = 10

/** The most a retry waits, per attempt that conflicted (D-183). */
const spread = 20

const opened = new AsyncLocalStorage<Open>()

/** The transaction a write joined, as a hook's joins its statement's (D-428). */
export const joinedBy: AsyncLocalStorage<Open> = new AsyncLocalStorage<Open>()

async function begun(open: Open): Promise<Transaction> {
	stated(open.sections)
	open.tx ??= open.serializable
		? open.app.adapter.begin({ isolation: 'serializable' })
		: open.app.adapter.begin()
	return open.tx
}

/**
 * The store's rows with their plugin fields decoded (D-122), each read kept
 * if a recording runs (D-154).
 */
function decoding(app: Running, store: Store): Store {
	const { models } = app.resolved
	return {
		find: async (read) => {
			const rows = await store.find(read)
			recordFind(models, read, rows)
			return decoded(models, read, rows)
		},
		count: async (read) => {
			recordCount(models, read)
			return store.count(read)
		},
		// It reads no plugin field (D-143).
		aggregate: async (read) => {
			recordCount(models, read)
			return store.aggregate(read)
		},
		write: async (write) =>
			decoded(models, write.read, await store.write(write)),
		last: async (write) => decoded(models, write.read, await store.last(write)),
	}
}

/** Counts a write, and the models whose rows it changes (D-329, D-426). */
function counted(open: Open, changes: readonly { model: string }[]): void {
	open.writes += 1
	for (const { model } of changes) open.wrote.set(model, open.writes)
}

/** A write in the transaction, after it locks the bounded parents (D-242). */
async function written(open: Open, write: Write): Promise<Row[]> {
	counted(open, write.changes)
	const tx = await begun(open)
	await touch(open.app.resolved.models, tx, write, open.touched)
	return tx.write(write)
}

/**
 * Queries in the transaction; `owner`'s last write may run alone, unless it
 * changes a bounded relation (D-99, D-242).
 */
function storeOf(open: Open, owner: boolean): Store {
	const { adapter, resolved } = open.app
	return decoding(open.app, {
		find: async (read) => (await begun(open)).find(read),
		count: async (read) => (await begun(open)).count(read),
		aggregate: async (read) => (await begun(open)).aggregate(read),
		write: async (write) => written(open, write),
		last: async (write) => {
			if (!owner || open.tx !== undefined || bounded(resolved.models, write)) {
				return written(open, write)
			}
			counted(open, write.changes)
			stated(open.sections)
			return adapter.write(write)
		},
	})
}

/** Runs in the open transaction; a failure rolls all of it back (D-36). */
async function joined<R>(open: Open, run: () => Promise<R>): Promise<R> {
	if (open.ended) {
		throw new Error(
			'The write or transaction this query belongs to has ended: await each query that a hook or a callback makes.',
		)
	}
	if (open.failure !== undefined) {
		throw new Error(
			'A query failed in this transaction, which rolls back: no other query runs in it.',
			{ cause: open.failure.error },
		)
	}
	try {
		return await tracked(open, run())
	} catch (error) {
		open.failure ??= { error }
		throw error
	}
}

/** Keeps `running` in `open` until it settles (D-208). */
async function tracked<R>(open: Open, running: Promise<R>): Promise<R> {
	open.pending.add(running)
	try {
		return await running
	} finally {
		open.pending.delete(running)
	}
}

/**
 * Runs `run` apart from the open transaction: its writes stay when that one
 * rolls back (D-400).
 */
export async function apart<R>(run: () => Promise<R>): Promise<R> {
	if (opened.getStore() === undefined) return run()
	return opened.exit(async () => aside.run(true, run))
}

/**
 * Runs a model's query, held in the open transaction from its call on: one
 * the callback does not wait for still ends before it (D-208).
 */
export async function held<R>(run: () => Promise<R>): Promise<R> {
	const open = opened.getStore()
	return open === undefined ? run() : tracked(open, run())
}

/** Waits for every query in it, those a settled one started included. */
async function settled(open: Open): Promise<void> {
	while (open.pending.size > 0) await Promise.allSettled(open.pending)
	open.ended = true
}

/** A transaction that failed to begin has nothing to roll back. */
async function rollback(open: Open): Promise<void> {
	await settled(open)
	const tx = await open.tx?.catch(() => undefined)
	// A lost connection refuses it: its error would hide the failure (D-36).
	await tx?.rollback().catch(() => undefined)
}

async function atomic<R>(
	app: Running,
	run: (open: Open) => Promise<R>,
	{ serializable = false, raced = false, owner = false } = {},
): Promise<R> {
	stopSharing()
	const open: Open = {
		app,
		tx: undefined,
		commits: [],
		failure: undefined,
		serializable,
		raced,
		owner,
		pending: new Set(),
		touched: new Map(),
		writes: 0,
		wrote: new Map(),
		sections: new Set(),
		savepoints: 0,
		ended: false,
	}
	let result: R
	try {
		result = await opened.run(open, run, open)
	} catch (error) {
		await rollback(open)
		// A conflict caught inside `run` still fails the attempt (D-179).
		const { failure } = open
		throw serializable && failure?.error instanceof Conflict
			? failure.error
			: error
	}
	await settled(open)
	if (open.failure !== undefined) {
		await rollback(open)
		throw open.failure.error
	}
	const tx = await open.tx
	try {
		if (tx !== undefined) await checkSizes(tx, open.touched)
	} catch (error) {
		await rollback(open)
		throw error
	}
	try {
		await tx?.commit()
	} catch (error) {
		// A deferred foreign key checks at the commit (D-99).
		throw error instanceof RelationViolation ? refused(error) : error
	}
	// Outside the transaction: a commit hook's queries open their own.
	await committed(app.logger, open.commits)
	return result
}

/**
 * The writes and own statements of the open transaction so far, none
 * outside one: a row read before the count changed may be stale (D-329).
 */
export function writesSoFar(): number | undefined {
	return opened.getStore()?.writes
}

/** The open transaction, if any. */
export const openNow = (): Open | undefined => opened.getStore()

/** A read: in the open transaction, else straight on the adapter. */
export async function reading<R>(
	app: Running,
	run: (store: Store) => Promise<R>,
): Promise<R> {
	const open = opened.getStore()
	if (open === undefined) {
		const { adapter } = app
		const reads = readsOver(adapter)
		return run(
			decoding(app, {
				find: async (read) => reads.find(read),
				count: async (read) => reads.count(read),
				aggregate: async (read) => reads.aggregate(read),
				write: async (write) => adapter.write(write),
				last: async (write) => adapter.write(write),
			}),
		)
	}
	return joined(open, async () => run(storeOf(open, false)))
}

/** A write: in the open transaction, else in its own (D-36). */
export async function writing<R>(
	app: Running,
	run: (store: Store, commits: Commit[]) => Promise<R>,
): Promise<R> {
	const open = opened.getStore()
	if (open !== undefined) {
		return joinedBy.run(open, async () =>
			joined(open, async () => run(storeOf(open, false), open.commits)),
		)
	}
	return atomic(app, async (own) => run(storeOf(own, true), own.commits), {
		owner: true,
	})
}

/**
 * Runs `run` again on a conflict, in a new transaction each time (D-179),
 * after a random wait that grows with each attempt: transactions that share
 * an index page drift apart (D-183).
 */
async function retried<R>(app: Running, run: () => Promise<R>): Promise<R> {
	let raced = false
	for (let attempt = 1; ; attempt += 1) {
		try {
			return await atomic(app, run, { serializable: true, raced })
		} catch (error) {
			if (!(error instanceof Conflict)) throw error
			// A raced create's unique violation (D-417): it does not race again.
			raced = error.cause instanceof PublicError
			if (attempt === attempts) {
				throw new PublicError(
					'CONFLICT',
					'This operation conflicted with another; try it again.',
					{ cause: error },
				)
			}
			await setTimeout(Math.random() * spread * attempt)
		}
	}
}

/**
 * Runs `run` in one transaction: if it throws, or if a query in it fails,
 * every write rolls back and the `*Commit` hooks never run. Inside another
 * `transaction`, it joins that one (D-36). With `isolation: 'serializable'`,
 * a conflict runs `run` again, 10 attempts at most (D-179, D-183).
 */
export async function transaction<R>(
	run: () => Promise<R>,
	options?: BeginOptions,
): Promise<R> {
	const serializable = options?.isolation === 'serializable'
	const open = opened.getStore()
	if (open !== undefined) {
		if (serializable && !open.serializable) {
			throw new Error(
				'A transaction cannot become serializable once it began; open the serializable transaction first.',
			)
		}
		return joined(open, run)
	}
	const app = current()
	if (app === undefined) {
		throw new Error('transaction runs on a started application.')
	}
	return app.work.run(async () =>
		serializable ? retried(app, run) : atomic(app, run),
	)
}

/**
 * Runs an adapter's own statement, `database.sql`, in the running
 * application's open transaction, else alone (D-137).
 */
export async function joining<R>(
	adapter: Adapter,
	run: (tx: Transaction | undefined) => Promise<R>,
): Promise<R> {
	const open = opened.getStore()
	if (open?.app.adapter === adapter) {
		// It may write any row.
		counted(open, [{ model: '*' }])
		return joined(open, async () => run(await begun(open)))
	}
	const app = current()
	if (app?.adapter !== adapter) return run(undefined)
	return app.work.run(async () => run(undefined))
}
