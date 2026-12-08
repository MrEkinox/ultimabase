// A unique target with filters next to it (D-437): two updates that race on
// one row, each only while it is pending, see the row as the first one left
// it. One updates it, the other finds it no longer pending, whether the write
// loads the row (a hook reads it) or not (Master's write by id), and when
// its filter reads other rows (a relation, a count).
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import type { Logger } from 'ultimabase'
import { defineApp, defineModel, master, PublicError } from 'ultimabase'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAdapter } from './adapter.ts'
import { inSchema, run, urls } from './test/servers.ts'

const quiet: Logger = {
	info: () => undefined,
	warn: () => undefined,
	error: () => undefined,
	child: () => quiet,
}
const M = { as: master }

// No hook: Master's update by id loads no row.
const Order = defineModel({
	name: 'Order',
	fields: (f) => ({ status: f.string(), handled: f.number({ integer: true }) }),
})

// A hook: the update loads the locked row.
const Ticket = defineModel({
	name: 'Ticket',
	fields: (f) => ({ status: f.string(), handled: f.number({ integer: true }) }),
}).with({ hooks: { beforeUpdate: () => undefined } })

// A filter on other rows: a club takes a first member only while it has none.
const Club = defineModel({
	name: 'Club',
	fields: (f) => ({
		name: f.string(),
		members: f.many(() => Member, { inverse: 'club' }),
		memberCount: f.count(() => Member, { from: 'members' }),
	}),
}).with({ relations: { memberCount: { where: ({ where }) => where({}) } } })

const Member = defineModel({
	name: 'Member',
	fields: (f) => ({ name: f.string(), club: f.one(() => Club) }),
})

async function waitingOnLock(
	watcher: Client,
	table: string,
	count: number,
): Promise<void> {
	for (let tries = 0; tries < 300; tries += 1) {
		const { rows } = await watcher.query<{ n: number }>(
			`select count(*)::int as n from pg_stat_activity
			 where wait_event_type = 'Lock' and query ilike $1`,
			[`%"${table}"%`],
		)
		if ((rows[0]?.n ?? 0) >= count) return
		await new Promise((resolve) => setTimeout(resolve, 10))
	}
	throw new Error('The writes never waited on the row lock.')
}

for (const url of urls) {
	describe(`two updates of a pending row racing on ${url}`, () => {
		let schema = ''
		let app: ReturnType<typeof defineApp>
		let other: Client
		let watcher: Client
		let statements = 0
		beforeEach(async () => {
			schema = `t_${randomUUID().replaceAll('-', '')}`
			await run(url, `create schema "${schema}"`)
			const database = createAdapter({
				url: inSchema(url, schema),
				log: () => {
					statements += 1
				},
			})
			app = defineApp({
				database,
				models: [Order, Ticket, Club, Member],
				logger: quiet,
			})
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

		for (const [model, table] of [
			[Order, 'order'],
			[Ticket, 'ticket'],
		] as const) {
			it(`updates it once, ${table === 'order' ? 'loading no row' : 'through the row a hook reads'}`, async () => {
				const data = { status: 'pending', handled: 0 }
				const { id } = await model.create({ data }, M)
				const accept = async () =>
					model.update(
						{
							where: { id, status: 'pending' },
							data: { status: 'accepted', handled: { increment: 1 } },
						},
						M,
					)
				// Both wait on the row `other` holds, then run one after the other.
				await other.query('begin')
				await other.query(`update "${table}" set "handled" = "handled"`)
				const pending = [accept, accept].map(async (write) =>
					write().then(
						() => 'updated',
						(error: unknown) =>
							error instanceof PublicError ? error.code : String(error),
					),
				)
				await waitingOnLock(watcher, table, 2)
				await other.query('commit')
				expect((await Promise.all(pending)).toSorted()).toEqual([
					'NOT_FOUND',
					'updated',
				])
				const { rows } = await other.query(
					`select "status", "handled" from "${table}"`,
				)
				expect(rows).toEqual([{ status: 'accepted', handled: 1 }])
			})
		}

		for (const [how, filter] of [
			['a count', { memberCount: 0 }],
			['a relation', { members: { none: {} } }],
			['a NOT', { NOT: { memberCount: { gt: 0 } } }],
		] as const) {
			it(`gives an empty club one member, filtered by ${how}`, async () => {
				const { id } = await Club.create({ data: { name: 'c' } }, M)
				const join = async (name: string) =>
					Club.update(
						{
							where: { id, ...filter },
							data: { members: { create: [{ name }] } },
						},
						M,
					)
				await other.query('begin')
				await other.query(`update "club" set "name" = "name"`)
				const pending = ['a', 'b'].map(async (name) =>
					join(name).then(
						() => 'updated',
						(error: unknown) =>
							error instanceof PublicError ? error.code : String(error),
					),
				)
				await waitingOnLock(watcher, 'club', 2)
				await other.query('commit')
				expect((await Promise.all(pending)).toSorted()).toEqual([
					'NOT_FOUND',
					'updated',
				])
				const { rows } = await other.query(`select "name" from "member"`)
				expect(rows).toHaveLength(1)
			})
		}

		it('deletes a club once, while it has no member', async () => {
			const { id } = await Club.create({ data: { name: 'c' } }, M)
			// One deletes the club while it is empty; the other gives it a
			// member first, so the delete finds it no longer empty.
			await other.query('begin')
			await other.query(`update "club" set "name" = "name"`)
			const removal = Club.delete({ where: { id, memberCount: 0 } }, M).then(
				() => 'deleted',
				(error: unknown) =>
					error instanceof PublicError ? error.code : String(error),
			)
			await waitingOnLock(watcher, 'club', 1)
			await other.query(
				`insert into "member" ("id", "name", "club_id", "created_at", "updated_at") values ($2, 'm', $1, now(), now())`,
				[id, randomUUID()],
			)
			await other.query('commit')
			expect(await removal).toBe('NOT_FOUND')
		})

		it('locks its row first only when a filter reads other rows', async () => {
			const { id } = await Club.create({ data: { name: 'c' } }, M)
			const sent = async (where: object) => {
				const before = statements
				await Club.update({ where: { id, ...where }, data: { name: 'c' } }, M)
				return statements - before
			}
			// Its own fields, inside OR and NOT: one statement, as before D-439.
			expect(await sent({ OR: [{ name: 'c' }, { NOT: { name: 'd' } }] })).toBe(
				1,
			)
			// A count inside AND: begin, the lock, the update and commit.
			expect(await sent({ AND: [{ memberCount: 0 }] })).toBe(4)
		})
	})
}
