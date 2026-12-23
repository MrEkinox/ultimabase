// An update or an upsert by a unique field other than `id` loads no row
// (D-341): its locked check and its change share one statement, as an
// update by id does (D-99).
import { AsyncLocalStorage } from 'node:async_hooks'
import { asUser, testApplication } from '@ultimabase/testing'
import { allow, defineApp, defineModel, master, transaction } from 'ultimabase'
import { describe, expect, it } from 'vitest'
import { createAdapter } from './adapter.ts'

const servers =
	'postgres://postgres:postgres@localhost:54315/postgres postgres://postgres:postgres@localhost:54318/postgres'
const [server = ''] = (process.env['TEST_DATABASE_URL'] ?? servers)
	.split(' ')
	.filter((url) => url !== '')

const M = { as: master }
const ada = { as: asUser({ id: 'ada' }) }
/** The statements the adapter sent. */
const sent: string[] = []
const database = createAdapter({
	url: server,
	log: (event) => sent.push(event.query.sql),
})

const Badge = defineModel({
	name: 'Badge',
	fields: (f) => ({
		slug: f.string({ unique: true }),
		uses: f.number({ integer: true, default: 0 }),
		label: f.string({ optional: true, validate: (value) => value }),
		owner: f.one(() => Owner, { optional: true }),
	}),
}).with({ access: { read: allow.public, update: allow.public } })

const Owner = defineModel({
	name: 'Owner',
	fields: (f) => ({ name: f.string() }),
})

/** Its update rule returns a filter. */
const Medal = defineModel({
	name: 'Medal',
	fields: (f) => ({ slug: f.string({ unique: true }), by: f.string() }),
}).with({
	access: {
		read: allow.public,
		create: allow.public,
		update: ({ caller, where }) =>
			where({ by: caller.kind === 'user' ? caller.user.id : '' }),
	},
})

const news = {
	where: { slug: 'news' },
	create: { slug: 'news', uses: 1 },
	update: { uses: { increment: 1 } },
	select: { uses: true },
} as const

/** Runs `run` outside the transaction open where it is called. */
const outside = AsyncLocalStorage.snapshot()

/** The statements `write` sends. */
async function statements(write: () => Promise<unknown>): Promise<number> {
	sent.length = 0
	await write()
	return sent.length
}

describe('writes by a unique field that load no row', () => {
	testApplication(defineApp({ database, models: [Badge, Owner, Medal] }), {
		database: 'declared',
	})

	it('updates by a unique field in one statement, as by id', async () => {
		const { id } = await Badge.create({ data: { slug: 'news' } }, M)
		const data = { uses: { increment: 1 } }
		const byId = await statements(async () =>
			Badge.update({ where: { id }, data }, M),
		)
		const bySlug = await statements(async () =>
			Badge.update({ where: { slug: 'news' }, data }, M),
		)
		expect([byId, bySlug]).toStrictEqual([1, 1])
		const [badge] = await Badge.findMany({ select: { uses: true } }, M)
		expect(badge).toStrictEqual({ uses: 2 })
	})

	it('reads first when the data changes the field or writes a relation', async () => {
		await Badge.create({ data: { slug: 'news' } }, M)
		const owner = await Owner.create({ data: { name: 'Ada' } }, M)
		const renamed = await statements(async () =>
			Badge.update({ where: { slug: 'news' }, data: { slug: 'old' } }, M),
		)
		const owned = await statements(async () =>
			Badge.update(
				{
					where: { slug: 'old' },
					data: { owner: { connect: { id: owner.id } } },
				},
				M,
			),
		)
		expect(renamed).toBeGreaterThan(1)
		expect(owned).toBeGreaterThan(1)
	})

	it('upserts a row it finds in one statement, and creates in two', async () => {
		const created = await statements(async () => Badge.upsert(news, M))
		const updated = await statements(async () => Badge.upsert(news, M))
		expect([created, updated]).toStrictEqual([2, 1])
		const [badge] = await Badge.findMany({ select: { uses: true } }, M)
		expect(badge).toStrictEqual({ uses: 2 })
	})

	it('reads first an upsert whose update data runs a validate', async () => {
		await Badge.create({ data: { slug: 'news' } }, M)
		const labelled = { ...news, update: { label: 'x' } }
		expect(
			await statements(async () => Badge.upsert(labelled, M)),
		).toBeGreaterThan(1)
	})
	it('upserts nothing on the row it finds, in one read (D-505)', async () => {
		const kept = {
			...news,
			update: {},
			select: { uses: true, updatedAt: true },
		}
		const badge = await Badge.upsert(kept, M)
		let again: unknown
		const found = await statements(async () => {
			again = await Badge.upsert(kept, M)
		})
		expect(again).toStrictEqual(badge)
		expect(sent.join()).not.toMatch(/\bupdate\b/iu)
		// The rule's filter is checked in the statement that reads the row.
		const where = { slug: 'gold' }
		const medal = { where, create: { ...where, by: 'ada' }, update: {} }
		const made = await Medal.upsert(medal, ada)
		const ruled = await statements(async () => {
			again = await Medal.upsert(medal, ada)
		})
		expect(again).toStrictEqual(made)
		const refused = await statements(async () =>
			expect(
				Medal.upsert(medal, { as: asUser({ id: 'bob' }) }),
			).rejects.toMatchObject({ code: 'ACCESS_DENIED' }),
		)
		expect([found, ruled, refused]).toStrictEqual([1, 1, 1])
	})

	it('locks the row an empty upsert finds in a transaction (D-505)', async () => {
		await Badge.create({ data: { slug: 'news' } }, M)
		const order: string[] = []
		let other: Promise<unknown> | undefined
		await transaction(async () => {
			await Badge.upsert({ ...news, update: {} }, M)
			other = outside(async () => {
				await Badge.update({ where: news.where, data: { uses: 9 } }, M)
				order.push('update')
			})
			await new Promise((resolve) => {
				setTimeout(resolve, 200)
			})
			order.push('transaction')
		})
		await other
		expect(order).toStrictEqual(['transaction', 'update'])
	})

	it('updates nothing in one read (D-505)', async () => {
		const badge = await Badge.create({ data: { slug: 'news' } }, M)
		const where = { slug: 'gold' }
		const medal = await Medal.create({ data: { ...where, by: 'ada' } }, M)
		const empty = { where: news.where, data: {} }
		const results: unknown[] = []
		const counts: number[] = []
		for (const write of [
			async () => Badge.update(empty, M),
			async () => Badge.updateMany(empty, M),
			async () => Badge.updateManyAndReturn(empty, M),
			async () => Medal.update({ where, data: {} }, ada),
		]) {
			counts.push(
				await statements(async () => {
					results.push(await write())
				}),
			)
			expect(sent.join()).not.toMatch(/\bupdate\b/iu)
		}
		expect(results).toStrictEqual([badge, { count: 1 }, [badge], medal])
		expect(counts).toStrictEqual([1, 1, 1, 1])
	})

	it.each([
		['update', async () => Badge.update({ where: news.where, data: {} }, M)],
		['updateMany', async () => Badge.updateMany({ data: {} }, M)],
		[
			'updateMany under a rule',
			async () => Badge.updateMany({ data: {} }, ada),
		],
	])('locks the row an empty %s finds (D-505)', async (_, empty) => {
		await Badge.create({ data: { slug: 'news' } }, M)
		const order: string[] = []
		let other: Promise<unknown> | undefined
		await transaction(async () => {
			await empty()
			other = outside(async () => {
				await Badge.update({ where: news.where, data: { uses: 9 } }, M)
				order.push('update')
			})
			await new Promise((resolve) => {
				setTimeout(resolve, 200)
			})
			order.push('transaction')
		})
		await other
		expect(order).toStrictEqual(['transaction', 'update'])
	})
})
