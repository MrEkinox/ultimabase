// A write racing another transaction that inserts the same unique value: it
// waits on that row, then fails as the kernel's UNIQUE_VIOLATION once the
// other commits, never as PostgreSQL's raw error. An upsert's create and a
// connectOrCreate's run once more, and find the row (D-417).
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import type { Changed, Logger } from 'ultimabase'
import {
	defineApp,
	defineModel,
	definePlugin,
	master,
	transaction,
} from 'ultimabase'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAdapter } from './adapter.ts'

const servers =
	'postgres://postgres:postgres@localhost:54315/postgres postgres://postgres:postgres@localhost:54318/postgres'
const urls = (process.env['TEST_DATABASE_URL'] ?? servers)
	.split(' ')
	.filter((url) => url !== '')

async function run(url: string, statement: string): Promise<void> {
	const client = new Client({ connectionString: url })
	await client.connect()
	try {
		await client.query(statement)
	} finally {
		await client.end()
	}
}

function inSchema(url: string, schema: string): string {
	const separator = url.includes('?') ? '&' : '?'
	const options = `-c search_path=${schema}`
	return `${url}${separator}options=${encodeURIComponent(options)}`
}

const quiet: Logger = {
	info: () => undefined,
	warn: () => undefined,
	error: () => undefined,
	child: () => quiet,
}
const M = { as: master }
const taken = {
	code: 'UNIQUE_VIOLATION',
	details: { model: 'Member', fields: ['code'] },
}

/** The commit hooks that ran, and the changes the feed gave. */
const log: string[] = []
const seen: Changed[] = []

const Club = defineModel({ name: 'Club', fields: () => ({}) })
const Member = defineModel({
	name: 'Member',
	fields: (f) => ({
		code: f.string({ unique: true }),
	}),
}).with({
	hooks: {
		afterCreateCommit: () => {
			log.push('member created')
		},
		afterUpdateCommit: () => {
			log.push('member updated')
		},
	},
})
const Badge = defineModel({
	name: 'Badge',
	fields: (f) => ({
		member: f.one(() => Member, { optional: true }),
		of: f.oneOf({ member: () => Member, club: () => Club }, { optional: true }),
	}),
}).with({
	hooks: {
		afterCreateCommit: () => {
			log.push('badge created')
		},
	},
})

/** A partial unique index: one open desk per room (D-454). */
const Desk = defineModel({
	name: 'Desk',
	fields: (f) => ({ room: f.string(), status: f.string({ default: 'new' }) }),
	indexes: [{ fields: ['room'], unique: true, where: { status: 'open' } }],
})

const feed = definePlugin({
	name: 'feed',
	manifest: {
		name: 'feed',
		version: '1.0.0',
		peerDependencies: { ultimabase: '*' },
	},
	changed: (changes) => {
		seen.push(...changes)
	},
})

const club = (change: Changed) =>
	change.model === 'Club' && change.kind === 'insert'

/** The feed's changes, once those before a club's insert all came. */
async function fed(): Promise<string[]> {
	const { id } = await Club.create({ data: {} }, M)
	await vi.waitFor(() => {
		const ids = seen
			.filter(club)
			.flatMap((change) => ('ids' in change ? (change.ids ?? []) : []))
		expect(ids).toContain(id)
	})
	return seen
		.filter((change) => !club(change))
		.map((change) => `${change.kind} ${change.model}`)
}

const coded = {
	where: { code: 'c' },
	create: { code: 'c' },
	update: { code: 'e' },
}

async function waitingOnLock(watcher: Client, table: string): Promise<void> {
	for (let tries = 0; tries < 300; tries += 1) {
		const { rows } = await watcher.query<{ n: number }>(
			`select count(*)::int as n from pg_stat_activity
			 where wait_event_type = 'Lock' and query ilike $1`,
			[`%"${table}"%`],
		)
		if ((rows[0]?.n ?? 0) > 0) return
		await new Promise((resolve) => setTimeout(resolve, 10))
	}
	throw new Error('The write never waited on the row lock.')
}

for (const url of urls) {
	describe(`a write that races a unique insert on ${url}`, () => {
		let schema = ''
		let app: ReturnType<typeof defineApp>
		let other: Client
		let watcher: Client
		beforeEach(async () => {
			schema = `t_${randomUUID().replaceAll('-', '')}`
			await run(url, `create schema "${schema}"`)
			const database = createAdapter({ url: inSchema(url, schema) })
			log.length = 0
			seen.length = 0
			const models = [Club, Member, Badge, Desk]
			const plugins = [feed.plugin()]
			app = defineApp({ database, models, plugins, logger: quiet })
			await app.start()
			other = new Client({ connectionString: inSchema(url, schema) })
			await other.connect()
			watcher = new Client({ connectionString: url })
			await watcher.connect()
		})
		afterEach(async () => {
			await other.end()
			await watcher.end()
			await app.stop()
			await run(url, `drop schema "${schema}" cascade`)
		})

		/**
		 * Inserts a member coded `c`, or an open desk in room `c`, committed once
		 * `write` waits on it.
		 */
		async function raced(
			write: () => Promise<unknown>,
			table: 'member' | 'desk' = 'member',
		): Promise<unknown> {
			const insert =
				table === 'member'
					? `insert into "member" ("id", "code", "created_at", "updated_at")
						 values ($1, 'c', now(), now())`
					: `insert into "desk" ("id", "room", "status", "created_at", "updated_at")
						 values ($1, 'c', 'open', now(), now())`
			await other.query('begin')
			await other.query(insert, [randomUUID()])
			const pending = write().catch((error: unknown) => error)
			await waitingOnLock(watcher, table)
			await other.query('commit')
			return pending
		}

		it('create: fails as a unique violation', async () => {
			const outcome = await raced(async () =>
				Member.create({ data: { code: 'c' } }, M),
			)
			expect(outcome).toMatchObject(taken)
		})

		it('update: fails as a unique violation', async () => {
			const member = await Member.create({ data: { code: 'd' } }, M)
			const outcome = await raced(async () =>
				Member.update({ where: { id: member.id }, data: { code: 'c' } }, M),
			)
			expect(outcome).toMatchObject(taken)
			expect(await Member.count({ where: { code: 'd' } }, M)).toBe(1)
		})

		it('upsert: its create runs once more, as the update of the row (D-417)', async () => {
			const outcome = await raced(async () => Member.upsert(coded, M))
			expect(outcome).toMatchObject({ code: 'e' })
			expect(await Member.count({}, M)).toBe(1)
			expect(log).toStrictEqual(['member updated'])
			// The undone insert's notification never comes.
			expect(await fed()).toStrictEqual(['update Member'])
		})

		it('upsert in a transaction: undone to a savepoint, the writes around kept', async () => {
			const outcome = await raced(async () =>
				transaction(async () => {
					await Club.create({ data: {} }, M)
					const member = await Member.upsert(coded, M)
					// Its savepoint released, its row kept.
					await Member.upsert(
						{ ...coded, where: { code: 'd' }, create: { code: 'd' } },
						M,
					)
					return member
				}),
			)
			expect(outcome).toMatchObject({ code: 'e' })
			expect(await Club.count({}, M)).toBe(1)
			expect(await Member.count({ where: { code: 'd' } }, M)).toBe(1)
		})

		it('upsert in a serializable transaction: the transaction runs again (D-179)', async () => {
			const serializable = { isolation: 'serializable' } as const
			const outcome = await raced(async () =>
				transaction(async () => {
					await Club.create({ data: {} }, M)
					return Member.upsert(coded, M)
				}, serializable),
			)
			expect(outcome).toMatchObject({ code: 'e' })
			expect(await Club.count({}, M)).toBe(1)
		})

		it('connectOrCreate: its create runs once more and connects the row (D-417)', async () => {
			const connectOrCreate = { where: { code: 'c' }, create: { code: 'c' } }
			const outcome = await raced(async () =>
				Badge.create(
					{ data: { member: { connectOrCreate } }, include: { member: true } },
					M,
				),
			)
			const [member] = await Member.findMany({}, M)
			expect(outcome).toMatchObject({ member: { id: member?.id, code: 'c' } })
			expect(await Member.count({}, M)).toBe(1)
			expect(log).toStrictEqual(['badge created'])
			expect(await fed()).toStrictEqual(['insert Badge'])
		})

		it('connectOrCreate of a oneOf: its create runs once more too', async () => {
			const member = { where: { code: 'c' }, create: { code: 'c' } }
			const outcome = await raced(async () =>
				Badge.create(
					{
						data: { of: { connectOrCreate: { member } }, member: undefined },
						include: { of: true },
					},
					M,
				),
			)
			expect(outcome).toMatchObject({ of: { member: { code: 'c' } } })
			expect(await Member.count({}, M)).toBe(1)
			expect(log).toStrictEqual(['badge created'])
		})

		it('upsert by a partial index: its create runs once more, as the update (D-454)', async () => {
			const where = { room: 'c', status: 'open' } as const
			const upsert = {
				where,
				create: { room: 'c' },
				update: { status: 'done' },
			}
			const outcome = await raced(async () => Desk.upsert(upsert, M), 'desk')
			expect(outcome).toMatchObject({ room: 'c', status: 'done' })
			expect(await Desk.count({}, M)).toBe(1)
		})

		it('a create in a transaction: fails as a unique violation', async () => {
			const outcome = await raced(async () =>
				transaction(async () => {
					await Club.create({ data: {} }, M)
					await Member.create({ data: { code: 'c' } }, M)
				}),
			)
			expect(outcome).toMatchObject(taken)
			expect(await Club.count({}, M)).toBe(0)
		})
	})
}
