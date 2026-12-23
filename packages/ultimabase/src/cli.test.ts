// The `ultimabase` command (D-105): the config it finds, `migrate create`,
// `migrate deploy`, `sync`, `start` and `dev`, on a fake database.
import { existsSync } from 'node:fs'
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { load } from './cli-config.ts'
import type { Io } from './cli-main.ts'
import { main, processIo, serve, serveFile } from './cli-main.ts'
import { fakeState, logs } from './test/migrating.ts'

const kernel = pathToFileURL(join(import.meta.dirname, 'index.ts')).href
const fake = pathToFileURL(join(import.meta.dirname, 'test/migrating.ts')).href

let dir = ''
let id = 0
let out: string[] = []
let err: string[] = []
let ran: (readonly string[])[] = []
const environment = process.env['NODE_ENV']

const io = (): Io => ({
	cwd: dir,
	out: (text) => out.push(text),
	err: (text) => err.push(text),
	now: () => new Date(Date.UTC(2026, 9, 22, 12, 30, Number(`${id}`.slice(-2)))),
	interactive: true,
	node: async (args) => {
		ran.push(args)
		return 7
	},
})

const run = async (...args: string[]) => main(args, io())

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'ultimabase-cli-'))
	out = []
	err = []
	ran = []
})

afterEach(async () => {
	process.env['NODE_ENV'] = environment
	delete process.env['ULTIMABASE_CLI_ENV']
	delete process.env['ULTIMABASE_CLI_SHARED']
	await rm(dir, { recursive: true })
})

/**
 * Writes a config whose models are `models` (name to field names, all
 * strings), on the fake database `state`, and returns its file name.
 */
async function config(
	state: string,
	models: Record<string, string[]>,
	options: { file?: string; database?: string } = {},
): Promise<string> {
	id += 1
	const file = options.file ?? `app${id}.config.ts`
	const defined = Object.entries(models).map(
		([name, fields]) =>
			`defineModel({ name: '${name}', fields: (f) => ({ ${fields.map((field) => `${field}: f.string()`).join(', ')} }) })`,
	)
	await writeFile(
		join(dir, file),
		[
			`import { defineApp, defineModel, memory } from '${kernel}'`,
			`import { fakeState, migrating, recording } from '${fake}'`,
			`export default defineApp({`,
			`	database: ${options.database ?? `migrating(fakeState('${state}'))`},`,
			`	models: [${defined.join(', ')}],`,
			`	logger: recording('${state}'),`,
			`})`,
		].join('\n'),
	)
	return file
}

const migrations = async () =>
	(await readdir(join(dir, 'migrations'))).toSorted()

const read = async (name: string) =>
	readFile(join(dir, 'migrations', name), 'utf8')

describe('the command line', () => {
	it('prints its usage on --help, and on a command it does not know', async () => {
		expect(await run('--help')).toBe(0)
		expect(out[0]).toContain('migrate create <name>')
		expect(await run('deploy')).toBe(1)
		expect(await run('migrate', 'create')).toBe(1)
		expect(await run('migrate', 'deploy', 'now')).toBe(1)
		expect(await run('sync', 'now')).toBe(1)
		expect(err.filter((line) => !line.startsWith('Usage:'))).toStrictEqual([
			"Unknown command 'deploy'.",
			"Unknown command 'migrate create'.",
			"Unknown command 'migrate deploy now'.",
			"Unknown command 'sync now'.",
		])
		err = []
		expect(await run()).toBe(1)
		expect(err).toStrictEqual([out[0]])
	})

	it('refuses an option it does not know in one sentence (D-105)', async () => {
		expect(await run('sync', '--forse')).toBe(1)
		expect(await run('sync', '--config')).toBe(1)
		expect(await run('sync', '--force=yes')).toBe(1)
		expect(err).toStrictEqual([
			"Unknown option '--forse'. Run `npx ultimabase --help`.",
			"Option '--config <value>' argument missing. Run `npx ultimabase --help`.",
			"Option '--force' does not take an argument. Run `npx ultimabase --help`.",
		])
	})

	it("refuses another command's option before it loads the config (D-496)", async () => {
		expect(await run('migrate', 'deploy', '--check')).toBe(1)
		expect(await run('sync', '--check')).toBe(1)
		expect(await run('migrate', 'deploy', '--force')).toBe(1)
		expect(await run('generate', '--force')).toBe(1)
		expect(err).toStrictEqual([
			"'migrate deploy' takes no --check. Run `npx ultimabase --help`.",
			"'sync' takes no --check. Run `npx ultimabase --help`.",
			"'migrate deploy' takes no --force. Run `npx ultimabase --help`.",
			"'generate' takes no --force. Run `npx ultimabase --help`.",
		])
	})

	it('prints the message alone of an error with a code (D-105)', async () => {
		await writeFile(
			join(dir, 'down.mjs'),
			"throw Object.assign(new Error('Cannot reach it.'), { code: 'ECONNREFUSED' })\n",
		)
		expect(await run('sync', '--config', 'down.mjs')).toBe(1)
		expect(err).toStrictEqual(['Cannot reach it.'])
	})

	it('prints the message alone of a refusal (D-119)', async () => {
		const errors = pathToFileURL(join(import.meta.dirname, 'errors.ts'))
		await writeFile(
			join(dir, 'refused.mjs'),
			`import { Refused } from '${errors.href}'\nthrow new Refused('Set it.')\n`,
		)
		expect(await run('sync', '--config', 'refused.mjs')).toBe(1)
		expect(err).toStrictEqual(['Set it.'])
	})

	it('writes to the process by default', async () => {
		const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
		const writeErr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
		expect(await main(['--help'])).toBe(0)
		processIo.err('refused')
		expect(write.mock.calls[0]?.[0]).toContain('Usage: ultimabase')
		expect(writeErr).toHaveBeenCalledWith('refused\n')
		expect(processIo.now()).toBeInstanceOf(Date)
		write.mockRestore()
		writeErr.mockRestore()
	})

	it('runs Node and returns its exit code', async () => {
		expect(await processIo.node(['-e', 'process.exitCode = 3'])).toBe(3)
	})

	it('refuses a folder without a config, and a --config that is not there', async () => {
		expect(await run('sync')).toBe(1)
		expect(err[0]).toBe(
			`There is no ultimabase.config.ts in ${dir}: write one that default-exports defineApp(...), or pass --config <path>.`,
		)
		expect(await run('sync', '--config', 'other.ts')).toBe(1)
		expect(err[1]).toBe(`There is no ${join(dir, 'other.ts')}.`)
	})

	it('finds ultimabase.config.ts, and refuses one that is not an application', async () => {
		await writeFile(join(dir, 'ultimabase.config.mjs'), 'export default {}\n')
		expect(await run('sync')).toBe(1)
		expect(err[0]).toBe(
			'ultimabase.config.mjs does not default-export defineApp(...).',
		)
		const empty = join(dir, 'empty.mjs')
		await writeFile(empty, '')
		await expect(load(empty)).rejects.toThrow('does not default-export')
	})

	it('prints the stack of an error that is not a refusal', async () => {
		await writeFile(join(dir, 'broken.mjs'), "throw new Error('broken')\n")
		await writeFile(join(dir, 'odd.mjs'), "throw 'odd'\n")
		expect(await run('sync', '--config', 'broken.mjs')).toBe(1)
		expect(err[0]).toMatch(/^Error: broken\n\s+at /)
		expect(await run('sync', '--config', 'odd.mjs')).toBe(1)
		expect(err[1]).toBe('odd')
	})
})

describe('migrate create', () => {
	it('names a file after the last one, whatever the clock says', async () => {
		const path = await config('create', { Locker: ['label'] })
		const at = async (now: string, name: string): Promise<void> => {
			const code = await main(['migrate', 'create', name, '--config', path], {
				...io(),
				now: () => new Date(now),
			})
			expect(code).toBe(0)
		}
		await at('2026-12-31T23:59:59Z', 'first')
		await at('2026-12-31T23:59:59Z', 'same_second')
		await at('2026-12-31T20:00:00Z', 'clock_behind')
		await at('2027-01-02T00:00:00Z', 'later')
		expect(await migrations()).toStrictEqual([
			'20261231235959_first.sql',
			'20270101000000_same_second.sql',
			'20270101000001_clock_behind.sql',
			'20270102000000_later.sql',
			'schema.json',
		])
	})

	it('writes the first migration and the snapshot, a file for SQL while no model changes, then the changes', async () => {
		const first = await config('create', { Locker: ['label'] })
		expect(await run('migrate', 'create', 'init', '--config', first)).toBe(0)
		const [file, schema] = await migrations()
		expect(file).toMatch(/^20261022123\d{3}_init\.sql$/)
		expect(schema).toBe('schema.json')
		expect(out).toStrictEqual([`Wrote migrations/${file}.`])
		const sql = await read(file ?? '')
		expect(sql).toMatch(
			/^-- ultimabase schema [0-9a-f]{64}\n\ncreate Locker;\n$/,
		)
		expect(JSON.parse(await read('schema.json'))).toStrictEqual({
			models: { Locker: ['label'] },
		})

		expect(await run('migrate', 'create', 'data', '--config', first)).toBe(0)
		const data = (await migrations()).find((name) => name.endsWith('_data.sql'))
		expect(out[1]).toBe(
			`Wrote migrations/${data}: no model changed, write your SQL in it.`,
		)
		expect((await read(data ?? '')).split('\n')).toStrictEqual([
			sql.split('\n')[0],
			'',
			'-- No model changed: write your SQL here.',
			'',
		])

		const second = await config('create', { Locker: ['title'] })
		expect(await run('migrate', 'create', 'rename', '--config', second)).toBe(0)
		const renamed = (await migrations()).find((name) =>
			name.endsWith('_rename.sql'),
		)
		expect((await read(renamed ?? '')).split('\n').slice(2)).toStrictEqual([
			'-- removing "Locker.label" deletes data.',
			'-- a rename? replace this drop and the line adding Locker.title with: rename label to title;',
			'drop Locker.label;',
			'',
			'-- adding "Locker.title" fails when Locker holds rows.',
			'add Locker.title;',
			'',
		])

		const third = await config('create', { Locker: ['name', 'code'] })
		expect(await run('migrate', 'create', 'split', '--config', third)).toBe(0)
		const split = (await migrations()).find((name) =>
			name.endsWith('_split.sql'),
		)
		expect((await read(split ?? '')).split('\n').slice(2, 6)).toStrictEqual([
			'-- removing "Locker.title" deletes data.',
			'-- a rename? replace this drop and the line adding the one you keep with one of:',
			'--   rename title to name;',
			'--   rename title to code;',
		])

		// A table's rename takes several statements, one per line (D-251).
		const moved = await config('create', { Cabinet: ['name', 'code'] })
		expect(await run('migrate', 'create', 'move', '--config', moved)).toBe(0)
		const move = (await migrations()).find((name) => name.endsWith('_move.sql'))
		expect((await read(move ?? '')).split('\n').slice(2, 7)).toStrictEqual([
			'-- removing Locker deletes its rows.',
			'-- a rename? replace this drop and the line adding Cabinet with:',
			'--   rename Locker to Cabinet;',
			'--   rekey Cabinet;',
			'drop Locker;',
		])

		const both = await config('create', {
			Box: ['name', 'code'],
			Crate: ['name', 'code'],
		})
		expect(await run('migrate', 'create', 'pack', '--config', both)).toBe(0)
		const pack = (await migrations()).find((name) => name.endsWith('_pack.sql'))
		expect((await read(pack ?? '')).split('\n').slice(2, 10)).toStrictEqual([
			'-- removing Cabinet deletes its rows.',
			'-- a rename? replace this drop and the line adding the one you keep with one of:',
			'--   rename Cabinet to Box;',
			'--   rekey Box;',
			'--',
			'--   rename Cabinet to Crate;',
			'--   rekey Crate;',
			'drop Cabinet;',
		])
	})

	it('writes a file without statements when only names changed', async () => {
		await config(
			'names',
			{ Locker: ['a', 'b'] },
			{ file: 'ultimabase.config.ts' },
		)
		expect(await run('migrate', 'create', 'init')).toBe(0)
		const reordered = await config('names', { Locker: ['b', 'a'] })
		expect(await run('migrate', 'create', 'order', '--config', reordered)).toBe(
			0,
		)
		const file = (await migrations()).find((name) =>
			name.endsWith('_order.sql'),
		)
		expect(await read(file ?? '')).toContain(
			'\n\n-- No statement: only names changed.\n',
		)
	})

	it('refuses a name that is not one, a database without migrations, and SQL files without schema.json', async () => {
		const file = await config('refused', { Locker: ['label'] })
		expect(await run('migrate', 'create', 'Add-Label', '--config', file)).toBe(
			1,
		)
		expect(err[0]).toBe(
			'"Add-Label" is not a migration name: use lowercase letters, digits and _.',
		)
		const empty = await config(
			'refused',
			{ Locker: ['label'] },
			{ database: 'memory()' },
		)
		expect(await run('migrate', 'create', 'init', '--config', empty)).toBe(1)
		expect(err[1]).toBe(
			'This database starts empty every time: it has no tables to migrate.',
		)
		expect(await run('migrate', 'create', 'init', '--config', file)).toBe(0)
		await rm(join(dir, 'migrations', 'schema.json'))
		expect(await run('migrate', 'create', 'next', '--config', file)).toBe(1)
		expect(err[2]).toBe(
			'migrations/ holds SQL files but no schema.json: restore it from version control.',
		)
	})

	// Regression: what followed the line break ran as SQL.
	it('keeps a message with a line break on its comment line (D-490)', async () => {
		fakeState('broken').says = {
			loses: "removing 'a\nb' fails",
			tries: "adding 'c\r\nd' fails",
			note: "The rows hold 'e\nf'",
		}
		const file = await config('broken', { Locker: ['label'] })
		expect(await run('migrate', 'create', 'init', '--config', file)).toBe(0)
		const [name = ''] = await migrations()
		expect((await read(name)).split('\n').slice(2)).toStrictEqual([
			"-- removing 'a b' fails.",
			"-- adding 'c d' fails.",
			'create Locker;',
			"-- The rows hold 'e f'.",
			'',
		])
	})

	it('refuses a schema.json a merge left conflicted', async () => {
		const file = await config('conflicted', { Locker: ['label'] })
		expect(await run('migrate', 'create', 'init', '--config', file)).toBe(0)
		const json = join(dir, 'migrations', 'schema.json')
		const text = await readFile(json, 'utf8')
		await writeFile(json, `<<<<<<< HEAD\n${text}=======\n${text}>>>>>>> main\n`)
		expect(await run('migrate', 'create', 'next', '--config', file)).toBe(1)
		expect(err[0]).toBe(
			"migrations/schema.json holds merge conflict markers: take the base branch's, delete your pending migration, then run `npx ultimabase migrate create <name>` again.",
		)
	})
})

describe('migrate deploy', () => {
	it('applies the pending migrations, once', async () => {
		const state = fakeState('deploy')
		const first = await config('deploy', { Locker: ['label'] })
		await run('migrate', 'create', 'init', '--config', first)
		const second = await config('deploy', { Locker: ['label', 'size'] })
		await run('migrate', 'create', 'size', '--config', second)
		const files = (await migrations()).filter((name) => name.endsWith('.sql'))
		out = []
		expect(await run('migrate', 'deploy', '--config', second)).toBe(0)
		expect(out).toStrictEqual(files.map((name) => `Applied ${name}.`))
		expect(state.stored?.by).toBe('deploy')
		expect(state.stored?.applied.map((given) => given.name)).toStrictEqual(
			files,
		)

		expect(await run('migrate', 'deploy', '--config', second)).toBe(0)
		expect(out[2]).toBe('The database is up to date.')
		expect(state.runs).toHaveLength(1)
	})

	it('stores the snapshot a deploy stopped before storing', async () => {
		const state = fakeState('stopped')
		const file = await config('stopped', { Locker: ['label'] })
		await run('migrate', 'create', 'init', '--config', file)
		const [name = ''] = await migrations()
		const sql = await read(name)
		const { createHash } = await import('node:crypto')
		const checksum = createHash('sha256').update(sql).digest('hex')
		state.stored = {
			snapshot: undefined,
			by: 'deploy',
			applied: [{ name, checksum }],
		}
		expect(await run('migrate', 'deploy', '--config', file)).toBe(0)
		expect(out[1]).toBe('The database is up to date.')
		expect(state.stored.snapshot).toStrictEqual({
			models: { Locker: ['label'] },
		})
	})

	it('refuses no migration, and models that changed since the last one', async () => {
		const first = await config('changed', { Locker: ['label'] })
		expect(await run('migrate', 'deploy', '--config', first)).toBe(1)
		expect(err[0]).toBe(
			'migrations/ holds no migration: run `npx ultimabase migrate create <name>` first.',
		)
		await run('migrate', 'create', 'init', '--config', first)
		const [name] = await migrations()
		const second = await config('changed', { Locker: ['title'] })
		expect(await run('migrate', 'deploy', '--config', second)).toBe(1)
		expect(err[1]).toBe(
			`The models changed after ${name} was written: run \`npx ultimabase migrate create <name>\`, then deploy again.`,
		)
	})

	it('says how to write again a migration a merge left out of order (#447)', async () => {
		const first = await config('merged', { Locker: ['label'] })
		await run('migrate', 'create', 'init', '--config', first)
		const [name] = await migrations()
		// The base branch's schema.json and the branch's merged cleanly: it
		// holds the models, which no file's header has.
		const merged = { models: { Locker: ['label', 'size'] } }
		await writeFile(
			join(dir, 'migrations', 'schema.json'),
			JSON.stringify(merged),
		)
		const second = await config('merged', merged.models)
		expect(await run('migrate', 'deploy', '--config', second)).toBe(1)
		expect(err[0]).toBe(
			`migrations/schema.json holds the models, and ${name} was written for others: a merge left your pending migration before it. Take the base branch's schema.json, delete your pending migration, then run \`npx ultimabase migrate create <name>\` again.`,
		)
	})

	it('refuses an applied migration that was edited or removed', async () => {
		const file = await config('edited', { Locker: ['label'] })
		await run('migrate', 'create', 'init', '--config', file)
		await run('migrate', 'deploy', '--config', file)
		const [name = ''] = await migrations()
		await writeFile(
			join(dir, 'migrations', name),
			`${await read(name)}-- edited\n`,
		)
		expect(await run('migrate', 'deploy', '--config', file)).toBe(1)
		expect(err[0]).toBe(
			`${name} was edited after it was applied to the database: restore it, and write the change with \`npx ultimabase migrate create <name>\`.\nRestore the dump you test on, or rebuild this database from the migrations with \`npx ultimabase reset\`.`,
		)
		const state = fakeState('edited')
		state.stored = {
			snapshot: state.stored?.snapshot,
			by: 'deploy',
			applied: [{ name: '20260101000000_gone.sql', checksum: 'x' }],
		}
		process.env['NODE_ENV'] = 'production'
		expect(await run('migrate', 'deploy', '--config', file)).toBe(1)
		expect(err[1]).toBe(
			'20260101000000_gone.sql was applied to the database, and migrations/ no longer holds it: restore it from version control.',
		)
	})

	it('reads a Windows checkout of the files it applied', async () => {
		const file = await config('crlf', { Locker: ['label'] })
		await run('migrate', 'create', 'init', '--config', file)
		await run('migrate', 'deploy', '--config', file)
		const [name = ''] = await migrations()
		const windows = (await read(name)).replaceAll('\n', '\r\n')
		await writeFile(join(dir, 'migrations', name), windows)
		expect(await run('migrate', 'deploy', '--config', file)).toBe(0)
		expect(out.at(-1)).toBe('The database is up to date.')
	})

	it('leaves a database that newer code migrated, and refuses a file older code adds', async () => {
		const file = await config('rollback', { Locker: ['label'] })
		await run('migrate', 'create', 'init', '--config', file)
		const before = await read('schema.json')
		const grown = await config('rollback', { Locker: ['label', 'kind'] })
		await run('migrate', 'create', 'add_kind', '--config', grown)
		await run('migrate', 'deploy', '--config', grown)
		const [, kind = ''] = await migrations()
		// The code rolls back to before add_kind.
		await rm(join(dir, 'migrations', kind))
		await writeFile(join(dir, 'migrations', 'schema.json'), before)
		const ahead = `The database is ahead of the models: ${kind} was applied after them.`
		out = []
		expect(await run('migrate', 'deploy', '--config', file)).toBe(0)
		expect(await run('migrate', 'status', '--config', file)).toBe(0)
		expect(out).toStrictEqual([ahead, ahead])
		const older = '20000101000000_older.sql'
		await writeFile(join(dir, 'migrations', older), '-- older\n')
		expect(await run('migrate', 'deploy', '--config', file)).toBe(1)
		expect(err).toStrictEqual([
			`${older} is pending, and the database applied ${kind} after it, which migrations/ does not hold: deploy the code that holds them.\nRestore the dump you test on, or rebuild this database from the migrations with \`npx ultimabase reset\`.`,
		])
	})

	it('refuses a database that sync changed, saying how to rebuild it in development', async () => {
		const file = await config('synced', { Locker: ['label'] })
		expect(await run('sync', '--config', file)).toBe(0)
		await run('migrate', 'create', 'init', '--config', file)
		const refused =
			'Development sync changed this database since its last deploy: deploy applies migrations only to a database they built.'
		expect(await run('migrate', 'deploy', '--config', file)).toBe(1)
		expect(err[0]).toBe(
			`${refused}\nRestore the dump you test on, or rebuild this database from the migrations with \`npx ultimabase reset\`.`,
		)
		process.env['NODE_ENV'] = 'production'
		expect(await run('migrate', 'deploy', '--config', file)).toBe(1)
		expect(err[1]).toBe(refused)
	})

	it('applies a data migration, and stops at a file the database refuses', async () => {
		const state = fakeState('data')
		state.rows = 3
		const file = await config('data', { Locker: ['label'] })
		await run('migrate', 'create', 'init', '--config', file)
		// Each config is written a second later, so the files keep this order.
		const later = async () => config('data', { Locker: ['label'] })
		await run('migrate', 'create', 'backfill', '--config', await later())
		await run('migrate', 'create', 'fix', '--config', await later())
		const [init = '', backfill = '', fix = ''] = await migrations()
		await writeFile(
			join(dir, 'migrations', backfill),
			`${await read(backfill)}update locker set label = 'x';\n`,
		)
		await writeFile(
			join(dir, 'migrations', fix),
			`${await read(fix)}update locker set label = null;\n`,
		)
		state.refuses = 'set label = null'
		out = []
		expect(await run('migrate', 'deploy', '--config', file)).toBe(1)
		expect(err[0]).toBe(
			[
				`Applied ${init}.`,
				`Applied ${backfill}.`,
				"  update locker set label = 'x': UPDATE 3",
				`${fix} was not applied: a row breaks it`,
				'The database rolled it back: fix it, then deploy again.',
			].join('\n'),
		)
		expect(state.stored?.applied.map((given) => given.name)).toStrictEqual([
			init,
			backfill,
		])
		await writeFile(
			join(dir, 'migrations', fix),
			`${await read(fix)}-- fixed\n`,
		)
		delete state.refuses
		expect(await run('migrate', 'deploy', '--config', file)).toBe(0)
		expect(out).toStrictEqual([
			`Applied ${fix}.`,
			'  update locker set label = null: UPDATE 3',
		])
	})

	it('shows the first line of each statement that changed rows, zero included', async () => {
		const state = fakeState('counts')
		state.rows = 0
		const file = await config('counts', { Locker: ['label'] })
		await run('migrate', 'create', 'init', '--config', file)
		const [init = ''] = await migrations()
		const long = `delete from locker where label in (${"'a', ".repeat(20)}'b')`
		await writeFile(
			join(dir, 'migrations', init),
			`${await read(init)}${long};\ninsert into locker (label)\nselect 'c';\n`,
		)
		out = []
		expect(await run('migrate', 'deploy', '--config', file)).toBe(0)
		expect(out).toStrictEqual([
			`Applied ${init}.`,
			`  ${long.slice(0, 80).trimEnd()}…: DELETE 0`,
			'  insert into locker (label)…: INSERT 0',
		])
	})

	it('says a file without a transaction rolled nothing back', async () => {
		const state = fakeState('outside')
		const file = await config('outside', { Locker: ['label'] })
		await run('migrate', 'create', 'init', '--config', file)
		const later = await config('outside', { Locker: ['label'] })
		await run('migrate', 'create', 'index_label', '--config', later)
		const [init = '', index = ''] = await migrations()
		const [first] = (await read(index)).split('\n', 1)
		await writeFile(
			join(dir, 'migrations', index),
			`${first}\n-- ultimabase no transaction\ncreate index concurrently on locker (label);\n`,
		)
		state.refuses = 'concurrently'
		expect(await run('migrate', 'deploy', '--config', file)).toBe(1)
		expect(err[0]).toBe(
			[
				`Applied ${init}.`,
				`${index} was not applied: a row breaks it`,
				'It ran without a transaction, so nothing was rolled back: undo what it left, such as an invalid index, then deploy again.',
			].join('\n'),
		)
	})
})

describe('migrate status', () => {
	it('lists what a deploy would apply, and exits 1 until nothing is left', async () => {
		const state = fakeState('status')
		const first = await config('status', { Locker: ['label'] })
		expect(await run('migrate', 'status', '--config', first)).toBe(1)
		expect(out).toStrictEqual([
			'migrations/ holds no migration: run `npx ultimabase migrate create <name>` first.',
		])
		await run('migrate', 'create', 'init', '--config', first)
		const [init] = await migrations()
		out = []
		expect(await run('migrate', 'status', '--config', first)).toBe(1)
		expect(out).toStrictEqual([`${init} is pending.`])
		await run('migrate', 'deploy', '--config', first)
		out = []
		expect(await run('migrate', 'status', '--config', first)).toBe(0)
		expect(out).toStrictEqual(['The database is up to date.'])

		const second = await config('status', { Locker: ['label', 'size'] })
		out = []
		expect(await run('migrate', 'status', '--config', second)).toBe(1)
		expect(out).toStrictEqual([
			`The models changed after ${init} was written: run \`npx ultimabase migrate create <name>\`, then deploy again.`,
		])

		state.stored = {
			snapshot: undefined,
			by: 'deploy',
			applied: state.stored?.applied ?? [],
		}
		out = []
		expect(await run('migrate', 'status', '--config', first)).toBe(1)
		expect(out).toStrictEqual([
			"The database's snapshot is not the models': run `npx ultimabase migrate deploy`.",
		])
	})

	it('says when sync changed the database', async () => {
		const file = await config('status-sync', { Locker: ['label'] })
		await run('sync', '--config', file)
		await run('migrate', 'create', 'init', '--config', file)
		const [init] = await migrations()
		expect(await run('migrate', 'status', '--config', file)).toBe(1)
		expect(out.slice(1)).toStrictEqual([
			expect.stringMatching(/^Development sync changed this database/),
			`${init} is pending.`,
		])
	})
})

describe('migrate check', () => {
	it('says without the database whether the migrations lead to the models (D-445)', async () => {
		const database = `{ ...migrating(fakeState('check')), start: () => { throw new Error('started') } }`
		const first = await config('check', { Locker: ['label'] }, { database })
		expect(await run('migrate', 'check', '--config', first)).toBe(1)
		expect(err).toStrictEqual([
			'migrations/ holds no migration: run `npx ultimabase migrate create <name>` first.',
		])
		await run('migrate', 'create', 'init', '--config', first)
		const [init] = await migrations()
		out = []
		expect(await run('migrate', 'check', '--config', first)).toBe(0)
		expect(out).toStrictEqual(['The migrations lead to the models.'])
		const models = { Locker: ['label', 'size'] }
		const second = await config('check', models, { database })
		expect(await run('migrate', 'check', '--config', second)).toBe(1)
		expect(err[1]).toBe(
			`The models changed after ${init} was written: run \`npx ultimabase migrate create <name>\`, then deploy again.`,
		)
		const merged = JSON.stringify({ models })
		await writeFile(join(dir, 'migrations', 'schema.json'), merged)
		expect(await run('migrate', 'check', '--config', second)).toBe(1)
		expect(err[2]).toMatch(/^migrations\/schema.json holds the models, and /)
	})

	it('refuses the last file with the schema.json of another, as deploy and reset do (D-496)', async () => {
		const state = fakeState('stale')
		const first = await config('stale', { Locker: ['label'] })
		await run('migrate', 'create', 'init', '--config', first)
		const base = await read('schema.json')
		const second = await config('stale', { Locker: ['label', 'size'] })
		await run('migrate', 'create', 'size', '--config', second)
		await writeFile(join(dir, 'migrations', 'schema.json'), base)
		const last = (await migrations()).findLast((file) => file.endsWith('.sql'))
		const refusal = `${last} leads to the models, and migrations/schema.json does not: a merge kept one without the other. If the file is pending, delete it, then run \`npx ultimabase migrate create <name>\` again; otherwise restore the schema.json committed with it.`
		expect(await run('migrate', 'check', '--config', second)).toBe(1)
		expect(await run('migrate', 'deploy', '--config', second)).toBe(1)
		expect(await run('reset', '--config', second)).toBe(1)
		expect(err).toStrictEqual([refusal, refusal, refusal])
		expect(state.stored).toBeUndefined()
	})
})

describe('reset', () => {
	it('drops the tables, applies every migration, and says what the next start syncs', async () => {
		const state = fakeState('reset')
		const first = await config('reset', { Locker: ['label'] })
		expect(await run('reset', '--config', first)).toBe(0)
		expect(out).toStrictEqual([
			'The database held no table.',
			'migrations/ holds no migration: the next start builds the tables.',
		])
		await run('sync', '--config', first)
		await run('migrate', 'create', 'init', '--config', first)
		const [init] = await migrations()
		out = []
		expect(await run('reset', '--config', first)).toBe(0)
		expect(out).toStrictEqual(['Dropped Locker.', `Applied ${init}.`])
		expect(state.stored?.by).toBe('deploy')

		const second = await config('reset', { Locker: ['label', 'size'] })
		out = []
		expect(await run('reset', '--config', second)).toBe(0)
		expect(out).toStrictEqual([
			'Dropped Locker.',
			`Applied ${init}.`,
			`The models changed after ${init} was written: the next start syncs them.`,
		])
		expect(state.stored?.snapshot).toStrictEqual({
			models: { Locker: ['label'] },
		})
	})

	it('drops nothing when another session holds a table', async () => {
		const state = fakeState('reset-held')
		const file = await config('reset-held', { Locker: ['label'] })
		await run('sync', '--config', file)
		state.locked = true
		expect(await run('reset', '--config', file)).toBe(1)
		expect(err[0]).toBe(
			[
				'UltimaBase did not reset the database: another session held a table.',
				'  drop Locker;',
				'  -- held past lock_timeout',
				"End that session's open transaction, in a database tool perhaps, then try again.",
			].join('\n'),
		)
		expect(out).toStrictEqual([])
	})

	it('stops at a file the database refuses, and refuses production', async () => {
		const state = fakeState('reset-refused')
		const file = await config('reset-refused', { Locker: ['label'] })
		await run('migrate', 'create', 'init', '--config', file)
		const [init] = await migrations()
		state.refuses = 'create Locker'
		expect(await run('reset', '--config', file)).toBe(1)
		expect(err[0]).toBe(
			`${init} was not applied: a row breaks it\nThe database rolled it back: fix it, then reset again.`,
		)
		process.env['NODE_ENV'] = 'production'
		expect(await run('reset', '--config', file)).toBe(1)
		expect(err[1]).toBe(
			'reset rebuilds only a development database: it is refused in production.',
		)
	})

	it('refuses a database on another machine without --force', async () => {
		const state = fakeState('reset-remote')
		state.remote = 'db.example.com'
		const file = await config('reset-remote', { Locker: ['label'] })
		await run('sync', '--config', file)
		expect(await run('reset', '--config', file)).toBe(1)
		expect(err).toStrictEqual([
			'reset drops every table, and db.example.com is not this machine: pass --force if it holds a development database.',
		])
		expect(state.stored?.by).toBe('sync')
		out = []
		expect(await run('reset', '--force', '--config', file)).toBe(0)
		expect(out).toStrictEqual([
			'Dropped Locker.',
			'migrations/ holds no migration: the next start builds the tables.',
		])
	})
})

describe('sync', () => {
	it('syncs the development database, and refuses losing data without --force', async () => {
		const state = fakeState('sync')
		const first = await config('sync', { Locker: ['label'] })
		expect(await run('sync', '--config', first)).toBe(0)
		expect(logs.get('sync')).toContain("Created the database's tables.")
		expect(await run('sync', '--config', first)).toBe(0)
		expect(out).toStrictEqual(['The database already matches the models.'])

		const second = await config('sync', { Locker: ['title'] })
		expect(await run('sync', '--config', second)).toBe(1)
		expect(err[0]).toMatch(
			/^UltimaBase did not sync Locker: removing "Locker.label" deletes data\./,
		)
		expect(await run('sync', '--force', '--config', second)).toBe(0)
		expect(logs.get('sync')).toContain(
			'Synced Locker: removed label, added title.',
		)
		expect(state.runs).toHaveLength(2)
	})

	it('names the migration that already holds a refused change (D-446)', async () => {
		fakeState('written')
		const first = await config('written', { Locker: ['label'] })
		await run('sync', '--config', first)
		await run('migrate', 'create', 'init', '--config', first)
		const second = await config('written', { Locker: ['title'] })
		expect(await run('sync', '--config', second)).toBe(1)
		expect(err[0]).toContain('or `npx ultimabase migrate create <name>`')
		await run('migrate', 'create', 'drop_label', '--config', second)
		const [, drop] = await migrations()
		const holds = [
			'  drop Locker.label;',
			`It is written in migrations/${drop}.`,
			'Run `npx ultimabase sync --force` to apply it to this development database.',
		].join('\n')
		expect(await run('sync', '--config', second)).toBe(1)
		expect(err[1]?.endsWith(holds)).toBe(true)
		expect(await serve(second, io())).toBe(1)
		expect(err[2]).toBe(err[1])
	})

	it('names a statement the database refuses, and how to fix its rows', async () => {
		const state = fakeState('tried')
		const first = await config('tried', { Locker: ['label'] })
		await run('sync', '--config', first)
		const fix = [
			'Fix those rows in this development database, or rebuild it from the migrations with `npx ultimabase reset`.',
			'In production, a migration fixes them: write it with `npx ultimabase migrate create <name>`.',
		]
		state.refuses = 'add Locker.size'
		const second = await config('tried', { Locker: ['label', 'size'] })
		expect(await run('sync', '--config', second)).toBe(1)
		expect(err[0]).toBe(
			[
				'UltimaBase did not sync Locker: adding "Locker.size" fails when Locker holds rows.',
				'  add Locker.size;',
				'  -- a row breaks it',
				...fix,
			].join('\n'),
		)
		state.refuses = 'drop Locker.label'
		const third = await config('tried', { Locker: [] })
		expect(await run('sync', '--force', '--config', third)).toBe(1)
		expect(err[1]).toBe(
			[
				'UltimaBase did not sync Locker: the database refused it.',
				'  drop Locker.label;',
				'  -- a row breaks it',
				...fix,
			].join('\n'),
		)
	})

	it('names a table another session held, and how to free it', async () => {
		const state = fakeState('held')
		const first = await config('held', { Locker: ['label'] })
		await run('sync', '--config', first)
		state.refuses = 'add Locker.size'
		state.locked = true
		const second = await config('held', { Locker: ['label', 'size'] })
		expect(await run('sync', '--config', second)).toBe(1)
		expect(err[0]).toBe(
			[
				'UltimaBase did not sync Locker: another session held its table.',
				'  add Locker.size;',
				'  -- held past lock_timeout',
				"End that session's open transaction, in a database tool perhaps, then try again.",
			].join('\n'),
		)
	})

	it('says it synced names that changed without a table', async () => {
		const first = await config('renamed', { Locker: ['a', 'b'] })
		expect(await run('sync', '--config', first)).toBe(0)
		const reordered = await config('renamed', { Locker: ['b', 'a'] })
		expect(await run('sync', '--config', reordered)).toBe(0)
		expect(out).toStrictEqual([])
		expect(logs.get('renamed')).toContain(
			"Synced the models' names: no table changed.",
		)
		expect(fakeState('renamed').runs).toHaveLength(2)
	})

	it('refuses production, and a database without migrations', async () => {
		const file = await config('prod', { Locker: ['label'] })
		process.env['NODE_ENV'] = 'production'
		expect(await run('sync', '--config', file)).toBe(1)
		expect(err[0]).toBe(
			'sync changes only a development database: run `npx ultimabase migrate deploy` in production.',
		)
		process.env['NODE_ENV'] = environment
		const empty = await config(
			'prod',
			{ Locker: ['label'] },
			{ database: 'memory()' },
		)
		expect(await run('sync', '--config', empty)).toBe(1)
		expect(err[1]).toBe(
			'This database starts empty every time: it has no tables to migrate.',
		)
	})
})

describe('start and dev', () => {
	it('starts the application in the process, production by default', async () => {
		const file = await config('start', { Locker: ['label'] })
		delete process.env['NODE_ENV']
		expect(await run('start', '--config', file)).toBe(1)
		expect(process.env['NODE_ENV']).toBe('production')
		expect(err[0]).toContain('run `npx ultimabase migrate deploy`')

		process.env['NODE_ENV'] = 'test'
		expect(await run('start', '--config', file)).toBe(0)
		await (await load(join(dir, file))).app.stop()
	})

	it('runs dev under node --watch, development by default', async () => {
		const file = await config('dev', { Locker: ['label'] })
		delete process.env['NODE_ENV']
		expect(await run('dev', '--config', file)).toBe(7)
		expect(process.env['NODE_ENV']).toBe('development')
		expect(ran).toStrictEqual([['--watch', serveFile, join(dir, file)]])
		expect(existsSync(serveFile)).toBe(true)
	})

	it('runs dev with the .env and .env.local beside the config, the last winning, which --watch also watches (D-171, D-363)', async () => {
		const file = await config('dev-env', { Locker: ['label'] })
		await writeFile(join(dir, '.env'), 'ULTIMABASE_CLI_ENV=file\n')
		await writeFile(join(dir, '.env.local'), 'ULTIMABASE_CLI_ENV=local\n')
		expect(await run('dev', '--config', file)).toBe(7)
		expect(ran).toStrictEqual([
			[
				'--watch',
				`--env-file=${join(dir, '.env')}`,
				`--env-file=${join(dir, '.env.local')}`,
				serveFile,
				join(dir, file),
			],
		])
		expect(process.env['ULTIMABASE_CLI_ENV']).toBeUndefined()
	})

	it('exits with the code of its first start when it fails and a program runs dev (D-356)', async () => {
		await writeFile(join(dir, 'broken.config.ts'), 'export default 1\n')
		const began = Date.now()
		const code = await main(['dev', '--config', 'broken.config.ts'], {
			...io(),
			interactive: false,
			node: processIo.node,
		})
		expect(code).toBe(1)
		expect(Date.now() - began).toBeLessThan(15_000)
	}, 30_000)
})

describe('the .env file (D-171)', () => {
	it("loads the .env beside the config for sync, reset and migrate create, not the working directory's", async () => {
		await mkdir(join(dir, 'backend'))
		const file = await config(
			'env',
			{ Locker: ['label'] },
			{ file: 'backend/app.config.ts' },
		)
		await writeFile(join(dir, '.env'), 'ULTIMABASE_CLI_ENV=root\n')
		await writeFile(
			join(dir, 'backend', '.env'),
			'ULTIMABASE_CLI_ENV=backend\n',
		)
		for (const command of [
			['sync'],
			['reset'],
			['migrate', 'create', 'init'],
		]) {
			delete process.env['ULTIMABASE_CLI_ENV']
			await run(...command, '--config', file)
			expect(process.env['ULTIMABASE_CLI_ENV']).toBe('backend')
		}
	})

	it('prefers .env.local to .env, and loads it without a .env (D-363)', async () => {
		const file = await config('env-local', { Locker: ['label'] })
		await writeFile(
			join(dir, '.env'),
			'ULTIMABASE_CLI_ENV=file\nULTIMABASE_CLI_SHARED=file\n',
		)
		await writeFile(join(dir, '.env.local'), 'ULTIMABASE_CLI_ENV=local\n')
		for (const command of [
			['sync'],
			['reset'],
			['migrate', 'create', 'init'],
			['migrate', 'check'],
			['generate'],
		]) {
			delete process.env['ULTIMABASE_CLI_ENV']
			delete process.env['ULTIMABASE_CLI_SHARED']
			await run(...command, '--config', file)
			expect(process.env['ULTIMABASE_CLI_ENV']).toBe('local')
			expect(process.env['ULTIMABASE_CLI_SHARED']).toBe('file')
		}
		await rm(join(dir, '.env'))
		delete process.env['ULTIMABASE_CLI_ENV']
		await run('sync', '--config', file)
		expect(process.env['ULTIMABASE_CLI_ENV']).toBe('local')
	})

	it('leaves a variable already set, and the production commands without either file', async () => {
		const file = await config('env-production', { Locker: ['label'] })
		await writeFile(join(dir, '.env'), 'ULTIMABASE_CLI_ENV=file\n')
		await writeFile(join(dir, '.env.local'), 'ULTIMABASE_CLI_ENV=local\n')
		process.env['ULTIMABASE_CLI_ENV'] = 'set'
		expect(await run('sync', '--config', file)).toBe(0)
		expect(process.env['ULTIMABASE_CLI_ENV']).toBe('set')
		delete process.env['ULTIMABASE_CLI_ENV']
		delete process.env['NODE_ENV']
		for (const command of [
			['start'],
			['migrate', 'deploy'],
			['migrate', 'status'],
		]) {
			await run(...command, '--config', file)
			expect(process.env['ULTIMABASE_CLI_ENV']).toBeUndefined()
		}
		await (await load(join(dir, file))).app.stop()
	})

	it('serves the application dev watches, or prints why it cannot', async () => {
		const file = await config('serve', { Locker: ['label'] })
		expect(await serve(file, io())).toBe(0)
		await (await load(join(dir, file))).app.stop()
		expect(await serve(undefined, io())).toBe(1)
		expect(err[0]).toContain('There is no ultimabase.config.ts')
	})
})
