// What every query of a model shares (D-18): the running application, the
// caller and the scope it reads through, and the shape it returns.
import { and } from './access.ts'
import type { Filter, Row } from './adapter.ts'
import { InvalidQuery } from './errors.ts'
import type { FindOperation } from './model.ts'
import type { Caller } from './rules.ts'
import type { Running } from './running.ts'
import type { ModelInfo } from './schema.ts'
import type { QueryScope } from './scope.ts'
import { planned } from './scope.ts'
import type { Shape } from './query-args.ts'
import { oneKeys, plan } from './query-args.ts'
import { project } from './query-project.ts'
import type { Store } from './transaction.ts'
import { readingOf } from './virtual-read.ts'
import type { Models } from './query-where.ts'
import { entries, unknownKey } from './query-where.ts'

export type Context = {
	readonly app: Running
	readonly models: Models
	readonly model: ModelInfo
	readonly caller: Caller
	readonly scope: QueryScope
}

export function given(
	args: unknown,
	model: string,
	keys: readonly string[],
	required: readonly string[],
): Map<string, unknown> {
	const found = new Map(args === undefined ? [] : entries(args, 'args'))
	for (const key of found.keys()) {
		if (!keys.includes(key)) throw unknownKey(key, model)
	}
	for (const key of required) {
		if (!found.has(key)) throw new InvalidQuery(key, `${key} is required.`)
	}
	return found
}

/** `select` and `include` of a single-row operation. */
export function picked(found: ReadonlyMap<string, unknown>): object {
	const args: { [key: string]: unknown } = {}
	for (const key of oneKeys) {
		if (found.has(key)) args[key] = found.get(key)
	}
	return args
}

/**
 * The rows a many-row operation's `where` selects that the caller reads, or
 * deletes (D-124).
 */
export async function filtered(
	context: Context,
	found: ReadonlyMap<string, unknown>,
	operation: FindOperation,
): Promise<Filter | undefined> {
	const { models, model, scope } = context
	const keys = new Set(['where'])
	const args = { where: found.get('where') }
	const build = () =>
		and(
			plan(models, model, args, '', 'one', keys, scope).read.where,
			scope.readable(model.name, operation),
		)
	return planned(scope, build, model, operation)
}

/** Each row, as `shape` shapes it (D-149) for the caller (D-44, D-151). */
export async function shapedRows(
	context: Context,
	store: Store,
	rows: readonly Row[],
	shape: Shape,
): Promise<unknown[]> {
	const reading = await readingOf(context, store, rows, shape)
	return rows.map((row) => project(row, shape, reading))
}

export async function first(
	context: Context,
	store: Store,
	rows: readonly Row[],
	shape: Shape,
): Promise<unknown> {
	const [shaped] = await shapedRows(context, store, rows.slice(0, 1), shape)
	return shaped ?? null
}
