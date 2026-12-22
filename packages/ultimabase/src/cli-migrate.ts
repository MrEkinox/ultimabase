// `migrate create` and `sync` (D-105), and the migration files both
// `migrate` commands read, which name a sync's refusal (D-446).
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Migration, Statement } from './adapter.ts'
import type { Internals } from './app-internals.ts'
import { kernelLogger, schemaOf } from './lifecycle.ts'
import { Refused } from './errors.ts'
import { hashOf, LosesData, migrationsOf, synced } from './migrate.ts'

export const header = '-- ultimabase schema '

/** For a statement a transaction refuses: `create index concurrently`. */
export const noTransaction = '-- ultimabase no transaction'
export const create = '`npx ultimabase migrate create <name>`'

export type Folder = {
	readonly files: readonly Migration[]
	readonly snapshot: unknown
}

/** The `.sql` files of `dir`, in name order. */
async function sqlFiles(dir: string): Promise<readonly Migration[]> {
	if (!existsSync(dir)) return []
	const names = (await readdir(dir))
		.filter((name) => name.endsWith('.sql'))
		.toSorted()
	return Promise.all(
		names.map(async (name) => {
			// A Windows checkout's line endings change neither checksum nor header.
			const text = await readFile(join(dir, name), 'utf8')
			const sql = text.replaceAll('\r\n', '\n')
			const checksum = createHash('sha256').update(sql).digest('hex')
			const [first = '', second] = sql.split('\n', 2)
			const schema = first.startsWith(header)
				? first.slice(header.length)
				: undefined
			return {
				name,
				sql,
				checksum,
				...(schema === undefined ? {} : { schema }),
				transaction: second !== noTransaction,
			}
		}),
	)
}

/** The `.sql` files of `dir` in name order, and its `schema.json`. */
export async function read(dir: string): Promise<Folder> {
	const files = await sqlFiles(dir)
	const json = join(dir, 'schema.json')
	if (!existsSync(json)) {
		if (files.length > 0) {
			throw new Refused(
				'migrations/ holds SQL files but no schema.json: restore it from version control.',
			)
		}
		return { files, snapshot: undefined }
	}
	const text = await readFile(json, 'utf8')
	// Left by merging a branch whose migration is not deployed yet.
	if (/^<{7}(?: |$)/m.test(text)) {
		throw new Refused(
			`migrations/schema.json holds merge conflict markers: take the base branch's, delete your pending migration, then run ${create} again.`,
		)
	}
	const snapshot: unknown = JSON.parse(text)
	return { files, snapshot }
}

/** `yyyyMMddHHmmss`, in UTC. */
const digits = (date: Date): string =>
	date.toISOString().replaceAll(/[-:T]/g, '').slice(0, 'yyyyMMddHHmmss'.length)

/**
 * The digits of `now`, or of the second after the last file's: a clock behind,
 * or a second file in one second, would sort before it.
 */
function stamp(now: Date, files: readonly Migration[]): string {
	const last = files.at(-1)?.name ?? ''
	const parts = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)_/.exec(last)
	if (parts === null || last < digits(now)) return digits(now)
	const [year = 0, month = 1, ...rest] = parts.slice(1).map(Number)
	return digits(new Date(Date.UTC(year, month - 1, ...rest) + 1000))
}

/** A hint's statements, one commented line each. */
const lines = (sql: readonly string[]): string[] =>
	sql.map((line) => `--   ${line};`)

/**
 * A removal's rename: the SQL that replaces it and the line adding its new
 * name, or each to choose from (D-232), one statement per line (D-251).
 */
function hint(rename: Statement['rename']): string[] {
	const to = rename?.to ?? []
	const replace = '-- a rename? replace this drop and the line adding'
	const [only, ...others] = to
	if (only === undefined) return []
	if (others.length === 0) {
		const [line, ...more] = only.sql
		return more.length === 0
			? [`${replace} ${only.name} with: ${line};`]
			: [`${replace} ${only.name} with:`, ...lines(only.sql)]
	}
	const apart = to.some(({ sql }) => sql.length > 1)
	return [
		`${replace} the one you keep with one of:`,
		...to.flatMap(({ sql }, at) => [
			...(apart && at > 0 ? ['--'] : []),
			...lines(sql),
		]),
	]
}

/** A message as one comment: an enum's value may hold a line break. */
const comment = (text: string): string =>
	`-- ${text.replaceAll(/[\r\n]+/g, ' ')}.`

function body(
	hash: string,
	statements: readonly Statement[],
	none: string,
): string {
	const blocks = statements.map(({ sql, loses, tries, rename, note }) =>
		[
			...(loses === undefined ? [] : [comment(loses)]),
			...(tries === undefined ? [] : [comment(tries)]),
			...hint(rename),
			`${sql};`,
			...(note === undefined ? [] : [comment(note)]),
		].join('\n'),
	)
	const parts = blocks.length > 0 ? blocks : [none]
	return `${header}${hash}\n\n${parts.join('\n\n')}\n`
}

/**
 * Writes the migration from `schema.json` to the models; with no model
 * changed, a file for the developer's SQL, as a data migration.
 */
export async function migrateCreate(
	{ options }: Internals,
	dir: string,
	name: string,
	now: Date,
): Promise<string> {
	if (!/^[a-z0-9_]+$/.test(name)) {
		throw new Refused(
			`"${name}" is not a migration name: use lowercase letters, digits and _.`,
		)
	}
	const migrations = migrationsOf(options.database)
	const schema = schemaOf(options)
	const to = migrations.snapshot(schema)
	const { files, snapshot: from } = await read(dir)
	const hash = hashOf(to)
	const file = `${stamp(now, files)}_${name}.sql`
	await mkdir(dir, { recursive: true })
	if (from !== undefined && hashOf(from) === hash) {
		const sql = body(hash, [], '-- No model changed: write your SQL here.')
		await writeFile(join(dir, file), sql, { flag: 'wx' })
		return `Wrote migrations/${file}: no model changed, write your SQL in it.`
	}
	const statements = migrations.plan(from, schema)
	const sql = body(hash, statements, '-- No statement: only names changed.')
	await writeFile(join(dir, file), sql, { flag: 'wx' })
	await writeFile(
		join(dir, 'schema.json'),
		`${JSON.stringify(to, null, '\t')}\n`,
	)
	return `Wrote migrations/${file}.`
}

/**
 * A sync's refusal to lose data, naming the newest migration that holds
 * its statements, if one does (D-446); any other error as it is.
 */
export async function namingWritten(
	error: unknown,
	dir: string,
): Promise<unknown> {
	if (!(error instanceof LosesData)) return error
	// Not `read`: a schema.json a merge broke must not hide the refusal.
	const file = (await sqlFiles(dir)).findLast(({ sql }) => {
		const held = new Set(sql.split('\n'))
		return error.statements.every((statement) => held.has(statement))
	})
	if (file === undefined) return error
	return new Refused(
		[
			...error.lines,
			`It is written in migrations/${file.name}.`,
			'Run `npx ultimabase sync --force` to apply it to this development database.',
		].join('\n'),
	)
}

/** Syncs a development database, losing data only with `force`. */
export async function sync(
	{ options }: Internals,
	dir: string,
	force: boolean,
): Promise<string | undefined> {
	if (process.env['NODE_ENV'] === 'production') {
		throw new Refused(
			'sync changes only a development database: run `npx ultimabase migrate deploy` in production.',
		)
	}
	const { database } = options
	migrationsOf(database)
	const schema = schemaOf(options)
	const logger = kernelLogger(options)
	await database.start(schema, logger)
	try {
		const ran = await synced(database, schema, logger, force)
		return ran === undefined
			? 'The database already matches the models.'
			: undefined
	} catch (error) {
		throw await namingWritten(error, dir)
	} finally {
		await database.stop()
	}
}
