// Development sync and the production check (D-105): the models' snapshot
// against the database's, through the adapter's `migrations`.
import { createHash } from 'node:crypto'
import type { Adapter, Migrations, Schema, Statement } from './adapter.ts'
import { MigrationFailed } from './adapter.ts'
import type { Logger } from './app-options.ts'
import { Refused } from './errors.ts'

/** The value with its keys sorted, so equal snapshots serialize alike. */
function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical)
	if (typeof value !== 'object' || value === null) return value
	const keys = Object.keys(value).toSorted()
	return Object.fromEntries(
		keys.map((key) => [key, canonical(Reflect.get(value, key))]),
	)
}

/** The SHA-256 of a snapshot's canonical JSON. */
export function hashOf(snapshot: unknown): string {
	return createHash('sha256')
		.update(JSON.stringify(canonical(snapshot)))
		.digest('hex')
}

/** The database's `migrations`, or a refusal naming what has none. */
export function migrationsOf(database: Adapter): Migrations {
	if (database.migrations === undefined) {
		throw new Refused(
			'This database starts empty every time: it has no tables to migrate.',
		)
	}
	return database.migrations
}

/** The field or model a removal may be, or those it may be one of (D-232). */
const choice = (names: readonly string[]): string =>
	names.length === 1 ? names.join('') : `one of ${names.join(', ')}`

/** Each oneOf's key, `Model.field`, which takes no dbName (D-247). */
const keysOf = (schema: Schema): ReadonlySet<string> =>
	new Set(
		schema.models.flatMap(({ name, fields }) =>
			fields.flatMap((field) =>
				field.kind === 'one' && field.of !== undefined
					? [`${name}.${field.name}`]
					: [],
			),
		),
	)

/** What a removal that may be a rename keeps its data with (D-232). */
function hints(keys: ReadonlySet<string>, rename: Statement['rename']) {
	const names = rename?.to.map(({ name }) => name) ?? []
	const { key, other } = Object.groupBy(names, (name) =>
		keys.has(name) ? 'key' : 'other',
	)
	return [
		other &&
			`  -- a rename? keep its data: give ${choice(other)} dbName: '${rename?.dbName}'.`,
		key &&
			`  -- a rename to ${choice(key)}? A oneOf's key takes no dbName: \`sync --force\` loses its data here, and \`migrate create\` writes the rename.`,
	].filter((line) => line !== undefined)
}

/**
 * A sync refused because it loses data; its statements let the commands
 * name the migration that already holds them (D-446).
 */
export class LosesData extends Refused {
	readonly lines: readonly string[]
	readonly statements: readonly string[]
	constructor(lines: readonly string[], losing: readonly Statement[]) {
		super(
			[
				...lines,
				'Run `npx ultimabase sync --force` to apply it to this development database,',
				'or `npx ultimabase migrate create <name>` to write it as a migration.',
			].join('\n'),
		)
		this.lines = lines
		this.statements = losing.map(({ sql }) => `${sql};`)
	}
}

function refusal(schema: Schema, losing: readonly Statement[]): LosesData {
	const keys = keysOf(schema)
	const models = [...new Set(losing.map((statement) => statement.model))]
	const why = losing.map((statement) => statement.loses).join('; ')
	const lines = [
		`UltimaBase did not sync ${models.join(', ')}: ${why}.`,
		...losing.flatMap(({ sql, rename }) => [
			...hints(keys, rename),
			`  ${sql};`,
		]),
	]
	return new LosesData(lines, losing)
}

/** What to do about a table another session held too long. */
export const held =
	"End that session's open transaction, in a database tool perhaps, then try again."

/** Why a tried statement failed, and how to fix the rows. */
function failure(
	statements: readonly Statement[],
	{ at, reason, locked }: MigrationFailed,
): string {
	const statement = statements.find((given) => given.sql === at)
	const model = statement?.model ?? 'the models'
	const why = locked
		? 'another session held its table'
		: (statement?.tries ?? 'the database refused it')
	return [
		`UltimaBase did not sync ${model}: ${why}.`,
		`  ${at};`,
		`  -- ${reason}`,
		...(locked
			? [held]
			: [
					'Fix those rows in this development database, or rebuild it from the migrations with `npx ultimabase reset`.',
					'In production, a migration fixes them: write it with `npx ultimabase migrate create <name>`.',
				]),
	].join('\n')
}

/**
 * Brings a development database to the models, refusing what loses data
 * unless `force`, and logs what changed. Returns the statements it ran, or
 * none when the database already matched.
 */
export async function synced(
	database: Adapter,
	schema: Schema,
	logger: Logger,
	force: boolean,
): Promise<readonly Statement[] | undefined> {
	const migrations = database.migrations
	if (migrations === undefined) return undefined
	const stored = await migrations.stored()
	const from = stored?.snapshot
	const to = migrations.snapshot(schema)
	if (from !== undefined && hashOf(from) === hashOf(to)) return undefined
	const statements = migrations.plan(from, schema)
	const losing = statements.filter((statement) => statement.loses !== undefined)
	if (losing.length > 0 && !force) throw refusal(schema, losing)
	try {
		await migrations.apply({ kind: 'sync', from, statements, to })
	} catch (error) {
		if (error instanceof MigrationFailed) {
			throw new Refused(failure(statements, error))
		}
		throw error
	}
	if (from === undefined) {
		logger.info("Created the database's tables.")
		return statements
	}
	if (statements.length === 0) {
		logger.info("Synced the models' names: no table changed.")
	}
	const changes = Map.groupBy(statements, (statement) => statement.model)
	for (const [model, made] of changes) {
		const does = made.map((statement) => statement.does).join(', ')
		logger.info(`Synced ${model}: ${does}.`)
	}
	return statements
}

/**
 * Refuses a production database whose snapshot is not the models', unless
 * a deploy applied migrations after them: the code was rolled back.
 */
export async function checked(
	database: Adapter,
	schema: Schema,
	logger: Logger,
): Promise<void> {
	const migrations = database.migrations
	if (migrations === undefined) return
	const stored = await migrations.stored()
	const deploy = 'run `npx ultimabase migrate deploy`, then start again.'
	if (stored?.snapshot === undefined) {
		throw new Refused(`The database has no UltimaBase schema: ${deploy}`)
	}
	const hash = hashOf(migrations.snapshot(schema))
	if (hashOf(stored.snapshot) === hash) return
	const at = stored.applied.findIndex((file) => file.schema === hash)
	const later = stored.applied.slice(at + 1).map((file) => file.name)
	if (at === -1 || later.length === 0) {
		throw new Refused(`The database's tables are not the models': ${deploy}`)
	}
	logger.warn(ahead(later))
}

/** What a database whose migrations follow the models' says. */
export const ahead = (later: readonly string[]): string =>
	`The database is ahead of the models: ${later.join(', ')} ${later.length === 1 ? 'was' : 'were'} applied after them.`
