// The queries a model sends to the running application (D-18): each one
// checked, run on the adapter, in the open transaction if any (D-36), and
// returned in the shape it asked for.
import { accessFor, and } from './access.ts'
import { InvalidQuery, PublicError } from './errors.ts'
import type { CountRead } from './adapter.ts'
import type { Identity } from './rules.ts'
import { isMaster } from './rules.ts'
import type { Running } from './running.ts'
import { current } from './running.ts'
import type { ModelInfo } from './schema.ts'
import type { Context } from './query-context.ts'
import { filtered, first, given, picked, shapedRows } from './query-context.ts'
import { oneKeys, plan, restrict, uniqueWhere } from './query-args.ts'
import { counted } from './virtual-read.ts'
import { lockOf } from './query-lock.ts'
import { entries, isObject, unknownKey } from './query-where.ts'
import { QueryScope, planned } from './scope.ts'
import type { Commit, Store } from './transaction.ts'
import { held, reading, writing } from './transaction.ts'
import { aggregate } from './aggregate.ts'
import { distinctOf, groupBy } from './group-by.ts'
import { removeMany } from './delete-many.ts'
import { updateMany, updateManyAndReturn } from './update-many.ts'
import { createMany, createManyAndReturn } from './create-many.ts'
import { upsert } from './upsert.ts'
import { connects, raceable } from './race.ts'
import { operations, traced } from './traced.ts'
import { create, remove, update } from './writes.ts'

export type Operation =
	| 'findMany'
	| 'findFirst'
	| 'findUnique'
	| 'findFirstOrThrow'
	| 'findUniqueOrThrow'
	| 'count'
	| 'exists'
	| 'aggregate'
	| 'groupBy'
	| 'create'
	| 'update'
	| 'upsert'
	| 'delete'
	| 'updateMany'
	| 'createMany'
	| 'updateManyAndReturn'
	| 'createManyAndReturn'
	| 'deleteMany'
	// The transports' upsert, which also says whether it created (D-142).
	| 'upserted'

const anonymous: Identity = Object.freeze({ kind: 'anonymous' })

/**
 * `{ as }` only; without it, the caller is anonymous (D-19). The kernel
 * completes a user one (D-121).
 */
export function callerOf(options: unknown, model: string): Identity {
	if (options === undefined) return anonymous
	const keys = new Map(entries(options, 'options'))
	for (const key of keys.keys()) {
		if (key !== 'as') throw unknownKey(`options.${key}`, model)
	}
	const caller = keys.get('as')
	if (caller === undefined) return anonymous
	if (!isObject(caller)) {
		throw new InvalidQuery('options.as', 'options.as must be a caller.')
	}
	switch (caller['kind']) {
		case 'anonymous':
			return anonymous
		case 'user':
			if (
				!isObject(caller['user']) ||
				typeof caller['user']['id'] !== 'string'
			) {
				throw new InvalidQuery('options.as', 'options.as.user must be { id }.')
			}
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the kernel reads only the id; the record's other fields are the server code's.
			return caller as Identity
		case 'master':
			// Only the kernel creates Master (D-19): a copy is a forgery.
			if (!isMaster(caller)) {
				throw new Error('options.as is a Master the kernel did not create.')
			}
			return caller
		default:
			throw new InvalidQuery('options.as', 'options.as must be a caller.')
	}
}

const manyKeys = new Set([
	'where',
	...oneKeys,
	'orderBy',
	'take',
	'skip',
	'cursor',
])
const distinctKeys = new Set([...manyKeys, 'distinct'])

async function find(
	context: Context,
	store: Store,
	asked: unknown,
	single: boolean,
): Promise<unknown> {
	const { models, model, scope } = context
	const { args, lock } = lockOf(asked)
	const keys = single ? manyKeys : distinctKeys
	const build = () => ({
		...plan(models, model, args, '', 'many', keys, scope),
		readable: scope.readable(model.name),
	})
	const { read, shape, readable } = await planned(scope, build, model)
	const take = read.take ?? 1
	const limited = single ? { ...read, take: Math.sign(take) } : read
	const distinct = single ? undefined : await distinctOf(context, args)
	if (lock && distinct !== undefined) {
		throw new InvalidQuery('lock', 'lock and distinct cannot be used together.')
	}
	const rows = await store.find({
		model: model.name,
		...restrict(limited, readable),
		...(distinct && { distinct }),
		...(lock && { lock: 'update' }),
	})
	if (single) return first(context, store, rows, shape)
	return shapedRows(context, store, rows, shape)
}

async function findUnique(
	context: Context,
	store: Store,
	asked: unknown,
): Promise<unknown> {
	const { models, model, scope } = context
	const { args, lock } = lockOf(asked)
	const found = given(args, model.name, ['where', ...oneKeys], ['where'])
	const build = () => ({
		...plan(models, model, picked(found), '', 'one', oneKeys, scope),
		where: and(
			uniqueWhere(models, model, found.get('where'), 'where', scope, true),
			scope.readable(model.name),
		),
	})
	const { read, shape, where } = await planned(scope, build, model)
	const rows = await store.find({
		model: model.name,
		...read,
		where,
		...(lock && { lock: 'update' }),
	})
	return first(context, store, rows, shape)
}

/** What an `exists` reads: its `where`, and the read rule. */
async function countRead(context: Context, args: unknown, keys = ['where']) {
	const { model } = context
	const found = given(args, model.name, keys, [])
	const where = await filtered(context, found, 'read')
	return { model: model.name, ...(where && { where }) }
}

/** What a `count` reads; with `distinct`, the keys it counts (D-421). */
async function counting(context: Context, args: unknown): Promise<CountRead> {
	const read = await countRead(context, args, ['where', 'distinct'])
	const distinct = await distinctOf(context, args)
	return { ...read, ...(distinct && { distinct }) }
}

type Run = (context: Context, store: Store, args: unknown) => Promise<unknown>
type Write = (
	context: Context,
	store: Store,
	commits: Commit[],
	args: unknown,
) => Promise<unknown>

type ReadOperation =
	| 'findMany'
	| 'findFirst'
	| 'findUnique'
	| 'findFirstOrThrow'
	| 'findUniqueOrThrow'
	| 'count'
	| 'exists'
	| 'aggregate'
	| 'groupBy'

/** The read, which fails with `NOT_FOUND` rather than return `null` (D-135). */
const orThrow =
	(read: Run): Run =>
	async (context, store, args) => {
		const row = await read(context, store, args)
		if (row !== null) return row
		throw new PublicError('NOT_FOUND', `No ${context.model.name} matches.`)
	}

const reads: { readonly [O in ReadOperation]: Run } = {
	findMany: async (context, store, args) => find(context, store, args, false),
	findFirst: async (context, store, args) => find(context, store, args, true),
	findUnique,
	findFirstOrThrow: orThrow(async (context, store, args) =>
		find(context, store, args, true),
	),
	findUniqueOrThrow: orThrow(findUnique),
	count: async (context, store, args) =>
		store.count(await counting(context, args)),
	// Reads at most one row, its `id` (D-244).
	exists: async (context, store, args) => {
		const read = { ...(await countRead(context, args)), fields: [], take: 1 }
		return (await store.find(read)).length > 0
	},
	aggregate,
	groupBy,
}

const writes: { readonly [O in Exclude<Operation, ReadOperation>]: Write } = {
	create,
	update,
	upsert: async (context, store, commits, args) =>
		(await upsert(context, store, commits, args)).row,
	upserted: upsert,
	delete: remove,
	updateMany,
	createMany,
	updateManyAndReturn,
	createManyAndReturn,
	deleteMany: removeMany,
}

function isRead(operation: Operation): operation is ReadOperation {
	return Object.hasOwn(reads, operation)
}

/** The running application and its model `name`. */
function runningModel(name: string): {
	readonly app: Running
	readonly model: ModelInfo
} {
	const app = current()
	const model = app?.resolved.models.get(name)
	if (app === undefined || model === undefined) {
		throw new Error(`${name} is not a model of a started application.`)
	}
	return { app, model }
}

/** What a query of `model` as `identity` reads through. */
export async function contextOf(
	app: Running,
	model: ModelInfo,
	identity: Identity,
): Promise<Context> {
	const caller = await app.complete(identity)
	const { models } = app.resolved
	const access = accessFor(models, caller, app.logger)
	const scope = new QueryScope(models, caller, access)
	return { app, models, model, caller, scope }
}

/** Runs one query of a model of the running application. */
export async function query(
	name: string,
	operation: Operation,
	args: unknown,
	options: unknown,
): Promise<unknown> {
	const { app, model } = runningModel(name)
	const identity = callerOf(options, name)
	counted()
	const message = () => ({
		model: name,
		operation: operation === 'upserted' ? ('upsert' as const) : operation,
		caller: identity,
	})
	return traced(operations, message, () =>
		held(async () =>
			app.work.run(async () => {
				const context = await contextOf(app, model, identity)
				if (isRead(operation)) {
					const read = reads[operation]
					return reading(app, async (store) => read(context, store, args))
				}
				const write = writes[operation]
				return writing(app, async (store, commits) => {
					const once = async () => write(context, store, commits, args)
					// Its create may race another (D-417).
					return connects(args) ? raceable(once, once) : once()
				})
			}),
		),
	)
}
