// What a plan gets wrong at its edges (D-490): a rename that changes a
// column's nullability, a connection without a schema, a type PostgreSQL does
// not convert, a name every object inherits, and an index built too late.
import type { Schema, SchemaField } from 'ultimabase'
import { describe, expect, it } from 'vitest'
import { postgres } from './index.ts'
import {
	eachInSchema,
	file,
	inSchema,
	logger,
	migrations,
	one,
	query,
	restart,
	scalar,
	schema,
	sync,
	type Scalar,
} from './test/migrations.ts'

eachInSchema()

type Indexes = Schema['models'][number]['indexes']

/** A locker of `fields`, with `indexes`. */
const locker = (
	fields: readonly SchemaField[],
	indexes: Indexes = [],
	name = 'Locker',
): Schema => ({ models: [{ name, fields, indexes }] })

const on = (...fields: string[]) => ({ fields, unique: false, contains: false })

const run = async (statement: string) => query(inSchema(schema), statement)

/** Each column, in PostgreSQL's type, and whether it takes null. */
const columns = async () =>
	run(
		`select table_name, column_name, udt_name, is_nullable
		from information_schema.columns where table_schema = '${schema}'
		and table_name not like 'ultimabase%' order by 1, 2`,
	)

describe('a rename hint', () => {
	it.each([
		['optional', false, true, 'drop'],
		['required', true, false, 'set'],
	])(
		'followed to a field made %s, gives the columns of a fresh database',
		async (_made, was, is, verb) => {
			const from = locker([scalar('label', 'string', { optional: was })])
			const to = locker([scalar('title', 'string', { optional: is })])
			await sync(undefined, to)
			const fresh = await columns()
			await migrations.reset()
			await sync(undefined, from)
			await run(
				"insert into locker values (gen_random_uuid(), now(), now(), 'A')",
			)
			const statements = migrations
				.plan(migrations.snapshot(from), to)
				.filter(({ sql }) => !sql.includes(' add column '))
				.flatMap((statement) =>
					(statement.rename?.to[0]?.sql ?? [statement.sql]).map((sql) => ({
						...statement,
						sql,
					})),
				)
			expect(statements.map(({ sql }) => sql)).toStrictEqual([
				'alter table "locker" rename column "label" to "title"',
				`alter table "locker" alter column "title" ${verb} not null`,
			])
			await migrations.apply({
				kind: 'sync',
				from: migrations.snapshot(from),
				statements,
				to: migrations.snapshot(to),
			})
			expect(await columns()).toStrictEqual(fresh)
			expect(await run('select title from locker')).toStrictEqual([
				{ title: 'A' },
			])
		},
	)
})

describe('a connection that finds no schema', () => {
	// Regression: the lock of a null name is never given, and both waited for it
	// forever.
	it('is refused by a sync and by a deploy', async () => {
		await restart(inSchema('no_such_schema'))
		const to = migrations.snapshot(locker([scalar('label', 'string')]))
		const refused =
			/finds no schema to hold the tables: create the one its search_path names/
		await expect(
			sync(undefined, locker([scalar('label', 'string')])),
		).rejects.toThrow(refused)
		for (const transaction of [true, false]) {
			const files = [file('1_a.sql', 'select 1;', transaction)]
			await expect(
				migrations.apply({ kind: 'deploy', files, known: ['1_a.sql'], to }),
			).rejects.toThrow(refused)
		}
	}, 10_000)
})

describe('a deploy that loses its connection', () => {
	it.each([{}, { statementTimeout: 60_000 }])(
		'names the file it ran outside a transaction (%o)',
		async (options) => {
			const database = postgres({ url: inSchema(schema), ...options })
			await database.start({ models: [] }, logger)
			try {
				await expect(
					database.migrations?.apply({
						kind: 'deploy',
						files: [
							file(
								'1_a.sql',
								'select pg_terminate_backend(pg_backend_pid());',
								false,
							),
						],
						known: ['1_a.sql'],
						to: migrations.snapshot(locker([])),
					}),
				).rejects.toMatchObject({ name: 'MigrationFailed', at: '1_a.sql' })
			} finally {
				await database.stop()
			}
		},
	)
})

describe('a plan', () => {
	it('empties a column a relation takes from a number, and gives it back', async () => {
		const users: Schema['models'][number] = {
			name: 'User',
			fields: [
				{
					kind: 'many',
					name: 'lockers',
					target: 'Locker',
					inverse: 'owner',
					join: false,
				},
			],
			indexes: [],
		}
		const number: Schema = {
			models: [
				{ ...users, fields: [] },
				...locker([scalar('ownerId', 'number', { optional: true })]).models,
			],
		}
		const relation: Schema = {
			models: [
				users,
				...locker([{ ...one('owner', 'User', 'lockers'), optional: true }])
					.models,
			],
		}
		await sync(undefined, number)
		await run('insert into locker values (gen_random_uuid(), now(), now(), 3)')
		await sync(number, relation)
		expect(await run('select owner_id from locker')).toStrictEqual([
			{ owner_id: null },
		])
		await sync(relation, number)
		await run('update locker set owner_id = 4.5')
	})

	it('creates, changes and removes a table named constructor', async () => {
		const none: Schema = { models: [] }
		const team = locker([scalar('label', 'string')], [], 'Constructor')
		await sync(undefined, none)
		await sync(none, team)
		await run(
			"insert into constructor values (gen_random_uuid(), now(), now(), 'A')",
		)
		const field = (more: Partial<Scalar> = {}) =>
			locker(
				[scalar('label', 'string'), scalar('constructor', 'string', more)],
				[],
				'Constructor',
			)
		await sync(team, field({ optional: true }))
		await run("update constructor set constructor = 'B'")
		await sync(field({ optional: true }), team)
		expect(await columns()).toMatchObject([
			{ column_name: 'created_at' },
			{ column_name: 'id' },
			{ column_name: 'label' },
			{ column_name: 'updated_at' },
		])
		await sync(team, none)
		expect(await columns()).toStrictEqual([])
		const [renamed] = migrations.plan(
			migrations.snapshot(team),
			locker([scalar('constructor', 'string')], [], 'Constructor'),
		)
		expect(renamed?.rename?.to).toMatchObject([
			{ name: 'Constructor.constructor' },
		])
		const [required] = migrations.plan(migrations.snapshot(team), field())
		expect(required?.sql).toBe(
			'alter table "constructor" add column "constructor" text collate "C" not null',
		)
		expect(required?.tries).toMatch(/fails when Constructor holds rows/)
	})

	it('builds an index before it changes the columns, unless it needs them', async () => {
		const label = scalar('label', 'string')
		const code = scalar('code', 'string', { optional: true })
		const from = locker([label, scalar('size', 'boolean')])
		const does = async (to: Schema) => {
			await migrations.reset()
			await sync(undefined, from)
			return (await sync(from, to)).map((statement) => statement.does)
		}
		const kept = scalar('size', 'boolean')
		expect(
			await does(locker([label, kept, code], [on('label'), on('code')])),
		).toStrictEqual(['indexed label', 'added code', 'indexed code'])
		// The new type would build the index a second time.
		expect(
			await does(locker([label, scalar('size', 'string')], [on('label')])),
		).toStrictEqual(['changed size to text', 'indexed label'])
	})

	it.each([{}, { nulls: 'equal' as const }])(
		'builds a conditional key again when a column of its condition changes type (%o)',
		async (more) => {
			const dated = (type: 'date' | 'string') =>
				locker(
					[scalar('label', 'string'), scalar('on', type)],
					[
						{
							fields: ['label'],
							unique: true,
							contains: false,
							where: { on: { equals: '2020-01-01' }, label: { not: '' } },
							...more,
						},
					],
				)
			await sync(undefined, dated('date'))
			await sync(dated('date'), dated('string'))
			await sync(dated('string'), dated('date'))
			// PostgreSQL gives the stored snapshot's keys back in its own order.
			const { snapshot } = (await migrations.stored()) ?? {}
			expect(migrations.plan(snapshot, dated('date'))).toStrictEqual([])
			const row = "(gen_random_uuid(), now(), now(), 'A', '2020-01-01')"
			await run(`insert into locker values ${row}`)
			await expect(run(`insert into locker values ${row}`)).rejects.toThrow(
				/duplicate key value/,
			)
		},
	)

	it('says that a new type may end two rows with one value of a unique key', () => {
		const unique = { fields: ['at', 'label'], unique: true, contains: false }
		const keys: Indexes = [
			unique,
			{ ...unique, where: { label: { equals: 'A' } } },
			{ ...unique, mode: 'insensitive' },
			{ ...unique, nulls: 'equal' },
		]
		const tried = (type: Scalar['type'], indexes: Indexes, given?: number) => {
			const seen = (at: Scalar) =>
				locker([at, scalar('label', 'string')], indexes)
			return migrations
				.plan(
					migrations.snapshot(seen(scalar('at', 'dateTime'))),
					seen(
						scalar('at', type, given === undefined ? {} : { default: given }),
					),
				)
				.filter(({ does }) => does.startsWith('changed'))
				.map(({ tries }) => tries)
		}
		for (const key of keys) {
			expect(tried('date', [key])).toStrictEqual([
				'changing "Locker.at" from timestamptz to date fails when two rows end with one value of a unique key',
			])
		}
		expect(tried('number', [unique], 5)).toStrictEqual([
			'changing "Locker.at" from timestamptz to double precision gives every row one value, which fails when two rows end with one value of a unique key',
		])
		const plain = [{ ...unique, unique: false }]
		expect(tried('date', plain)).toStrictEqual([undefined])
		expect(tried('number', plain, 5)).toStrictEqual([undefined])
	})
})
