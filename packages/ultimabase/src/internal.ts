// What official packages read from an application (D-130), kept off the
// documented surface: new runs of it on another database, quieter, the
// running plugins' APIs, what raw SQL and tests on the declared database
// need (D-137), what live reads need (D-154), the feed tests call (D-168),
// the pages functions return (D-182), the reset route (D-188) and the
// master key's header the rate limit checks (D-218) and the Standard Schema
// check a job's input takes (D-221), the deepest filter (D-228) and a
// plugin's stored value rewritten without hooks (D-366), a write kept apart
// from the open transaction (D-400), and a field under other rules (D-213).
import type { Adapter, Feed } from './adapter.ts'
import { internalsOf } from './app-internals.ts'
import type { Logger } from './app-options.ts'
import { consoleLogger } from './console-logger.ts'
import type { FieldDefinition } from './definition.ts'
import { build, fieldDefinitions } from './definition.ts'
import type { Lifecycle } from './lifecycle.ts'
import { lifecycle } from './lifecycle.ts'
import { isObject } from './query-where.ts'
import { current } from './running.ts'
import type { Caller, Identity } from './rules.ts'

export type { Lifecycle }
export type { Scratch } from './scratch.ts'
export { scratchable, scratchOf } from './scratch.ts'
export { isRow } from './field-codec.ts'
export type { PageSource } from './page.ts'
export { pageSource } from './page.ts'
export { apart, joining } from './transaction.ts'
export { masterKeyHeader } from './identify.ts'
export { setUserKind } from './user-kinds.ts'
export { snake } from './snake.ts'
export { issueOf } from './write-data.ts'
export { decimalPattern } from './decimal.ts'
export { checked, standardOf } from './validation.ts'
export type { Recorded } from './recorder.ts'
export { recording, recordingRuns, recordingVirtuals } from './recorder.ts'
export { required, SharedReads } from './live-shared.ts'
export type { Judge, LivePlan, LiveReader } from './live.ts'
export {
	afterKeys,
	inMemory,
	liveSchema,
	livePlan,
	liveReader,
	matches,
	sortKeys,
	storedRows,
} from './live.ts'
export { compareKeys } from './memory-values.ts'
export { maxFilterDepth } from './query-where.ts'
export { maxWriteDepth } from './write-data.ts'
export { logFailure } from './traced.ts'
export { appLogger } from './running.ts'
export type { StoredField } from './stored-fields.ts'
export { storedFields } from './stored-fields.ts'
export { knownKeys } from './known-keys.ts'

/** `logger` without its info lines. */
function quieted(logger: Logger): Logger {
	return {
		info: () => undefined,
		warn: logger.warn.bind(logger),
		error: logger.error.bind(logger),
		child: (bindings) => quieted(logger.child(bindings)),
	}
}

/** The application's database, and new runs of it on another (D-130). */
export type QuietRuns = {
	readonly declared: Adapter
	/** A run on `database`, without info lines. */
	readonly on: (database: Adapter) => Lifecycle
}

/**
 * Runs of the application `defineApp` returned as `app`, or `undefined` for
 * another value.
 */
export function quietRuns(app: unknown): QuietRuns | undefined {
	const options = internalsOf(app)?.options
	if (options === undefined) return undefined
	const logger = quieted(options.logger ?? consoleLogger())
	return {
		declared: options.database,
		on: (database) => lifecycle({ ...options, database, logger }),
	}
}

/** The running application's change feed, if a plugin takes it (D-168). */
export function runningFeed(): Feed | undefined {
	return current()?.feed
}

/** The running application's plugin API named `name`, if any. */
export function runningApi(name: string): unknown {
	return current()?.apis.get(name)
}

/**
 * `identity` completed with its plugins' keys, as a rule receives it
 * (D-121): a plugin that checks a rule before its own operation (D-351).
 */
export async function completedCaller(identity: Identity): Promise<Caller> {
	const app = current()
	if (app === undefined) throw new Error('No application is running.')
	return app.complete(identity)
}

/**
 * Empties the running application's database once its running operations
 * are over, new ones held until then, then has its live reads read again
 * (D-188).
 */
export async function emptyRunning(): Promise<void> {
	const app = current()
	if (app === undefined) throw new Error('No application is running.')
	await app.work.alone(5000, async () => app.adapter.empty())
	app.feed?.missed()
}

/**
 * A value a builder returned: its kind, its rules, and the same field under
 * other rules, as `defineRole` gives its relations (D-213); `undefined` for
 * another value.
 */
export function ruledField(value: unknown):
	| {
			readonly kind: FieldDefinition['kind']
			readonly rules: object | undefined
			readonly ruled: (rules: object) => object
	  }
	| undefined {
	const definition = isObject(value) ? fieldDefinitions.get(value) : undefined
	if (definition === undefined) return undefined
	const { kind, rules } = definition
	return { kind, rules, ruled: (next) => build({ ...definition, rules: next }) }
}
