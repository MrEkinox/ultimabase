// What the realtime plugin asks the kernel (D-154): the reads a caller's
// construction made, a live read's plan, and that plan tested on a row as
// `memory()` reads it.
import { asUser } from '@ultimabase/testing'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Filter, Row } from './adapter.ts'
import { defineApp, defineModel, master, memory } from './index.ts'
import {
	compareKeys,
	inMemory,
	livePlan,
	liveReader,
	SharedReads,
	liveSchema,
	matches,
	recording,
	sortKeys,
	storedRows,
} from './internal.ts'
import { recordExpiry } from './recorder.ts'

const M = { as: master }
const ada = asUser({ id: 'ada' })

const Author = defineModel({
	name: 'Author',
	fields: (f) => ({
		name: f.string(),
		posts: f.many(() => Post, { inverse: 'author' }),
	}),
}).with({
	access: {
		read: ({ caller, where }) =>
			caller.kind === 'master' || where({ name: { not: 'Hidden' } }),
	},
})
/** How many reads `beforeFind` narrowed. */
let narrowed = 0
/** A user reads the open posts; `beforeFind` hides the drafts. */
const Post = defineModel({
	name: 'Post',
	fields: (f) => ({
		title: f.string({ search: true }),
		rank: f.number({ integer: true, optional: true }),
		open: f.boolean({ default: true }),
		draft: f.boolean({ default: false }),
		author: f.one(() => Author, { optional: true }),
	}),
}).with({
	access: {
		read: ({ caller, where }) =>
			caller.kind === 'master' || where({ open: { equals: true } }),
	},
	hooks: {
		beforeFind: ({ caller, where }) => {
			if (caller.kind === 'master') return undefined
			narrowed += 1
			return where({ draft: false })
		},
	},
})

/** Whose reviews a user reads: a rule a row answers alone, by its relation's key. */
let reviewed = ''
const Review = defineModel({
	name: 'Review',
	fields: (f) => ({
		text: f.string(),
		author: f.one(() => Author, { optional: true }),
	}),
}).with({
	access: {
		read: ({ caller, where }) =>
			caller.kind === 'master' ||
			where({ author: { is: { id: { equals: reviewed } } } }),
	},
})

type Where = NonNullable<Parameters<typeof Post.findMany>[0]>['where']

const first = (rows: readonly Row[]): Row => {
	const [row] = rows
	if (row === undefined) throw new Error('No row.')
	return row
}

let app: ReturnType<typeof defineApp>
beforeEach(async () => {
	app = defineApp({ database: memory(), models: [Author, Post, Review] })
	await app.start()
})
afterEach(async () => app.stop())

const seeded = async () => {
	const author = await Author.create({ data: { name: 'Ada' } }, M)
	const titles = ['b', 'a', 'c', 'B', 'é']
	for (const [at, title] of titles.entries()) {
		await Post.create(
			{
				data: {
					title,
					...(at % 2 === 0 ? { rank: at } : {}),
					author: { connect: { id: author.id } },
				},
			},
			M,
		)
	}
	return author
}

describe('recording', () => {
	it('keeps what each read reached, its relations included', async () => {
		const author = await seeded()
		const { result, reads } = await recording(async () =>
			Post.findMany(
				{ where: { title: { equals: 'a' } }, include: { author: true } },
				M,
			),
		)
		expect(result).toHaveLength(1)
		expect(reads).toEqual([
			{
				model: 'Post',
				where: { title: { equals: 'a' } },
				ids: [result[0]?.id],
				fields: [
					'id',
					'createdAt',
					'updatedAt',
					'title',
					'rank',
					'open',
					'draft',
				],
				filters: ['title'],
			},
			{
				model: 'Author',
				ids: [author.id],
				relation: 'Post.author',
				fields: ['id', 'createdAt', 'updatedAt', 'name'],
				filters: [],
			},
		])
	})

	it('keeps a count, its sorts through relations and nested includes', async () => {
		await seeded()
		const { reads } = await recording(async () => {
			await Post.count({ where: { open: { equals: true } } }, M)
			await Author.findMany(
				{
					orderBy: { posts: { _count: 'desc' } },
					include: {
						_count: { select: { posts: true } },
						posts: {
							where: { rank: { gt: 0 } },
							orderBy: { author: { name: 'asc' } },
							include: { author: true },
						},
					},
				},
				M,
			)
		})
		expect(reads.map(({ model, relation }) => [model, relation])).toEqual([
			['Post', undefined],
			['Author', undefined],
			['Post', 'Author.posts'],
			['Post', 'Author.posts'],
			['Post', 'Author.posts'],
			['Author', 'Post.author'],
			['Author', 'Post.author'],
		])
		expect(reads[0]).toEqual({
			model: 'Post',
			where: { open: { equals: true } },
			fields: [],
			filters: ['open'],
		})
		expect(reads[4]?.ids).toHaveLength(2)
	})

	it('keeps the fields a read returns and the ones that choose its rows', async () => {
		await seeded()
		const { reads } = await recording(async () => {
			await Post.findMany(
				{
					where: { OR: [{ rank: { gt: 0 } }, { NOT: { title: 'a' } }] },
					orderBy: [{ author: { name: 'asc' } }, { rank: 'desc' }],
					distinct: ['open'],
					select: { title: true },
				},
				M,
			)
			await Post.aggregate(
				{ where: { draft: false }, _sum: { rank: true }, _count: true },
				M,
			)
			await Post.groupBy({ by: ['author', 'open'], _max: { rank: true } }, M)
			const where = { draft: false }
			await Post.count({ where, distinct: ['author', 'open'] }, M)
		})
		const own = reads.filter(({ relation }) => relation === undefined)
		expect(own.map(({ fields, filters }) => ({ fields, filters }))).toEqual([
			{ fields: ['id', 'title'], filters: ['rank', 'title', 'author', 'open'] },
			{ fields: ['rank'], filters: ['draft'] },
			{ fields: ['rank'], filters: ['author', 'open'] },
			{ fields: [], filters: ['draft', 'author', 'open'] },
		])
	})

	it('keeps no filter fields for a text search, which reads the searched ones', async () => {
		await seeded()
		const { reads } = await recording(async () => {
			await Post.count({ where: { AND: [{ _search: 'a' }] } }, M)
			await Post.findMany(
				{
					where: { _search: 'a' },
					orderBy: [{ _relevance: 'desc' }],
				},
				M,
			)
		})
		expect(reads.map(({ filters }) => filters)).toEqual([undefined, undefined])
	})

	it('keeps the read rule of a relation it sorts or groups by', async () => {
		await seeded()
		await Post.create({ data: { title: 'alone' } }, { as: master })
		const { reads } = await recording(async () => {
			await Post.findMany(
				{ orderBy: { author: { name: 'asc' } }, include: { author: true } },
				{ as: ada },
			)
			await Post.groupBy({ by: ['author'], _count: true }, { as: ada })
			await Post.count({ distinct: ['author'] }, { as: ada })
		})
		const followed = reads.filter(({ relation }) => relation !== undefined)
		expect(followed.map(({ where }) => where !== undefined)).toEqual([
			true,
			true,
			true,
			true,
		])
		expect(followed[1]?.ids).toHaveLength(1)
	})

	it('keeps a beforeFind read and nothing outside a recording', async () => {
		await seeded()
		await Post.findMany({}, M)
		const { reads } = await recording(async () =>
			Post.findMany({}, { as: ada }),
		)
		expect(reads).toHaveLength(1)
		expect(reads[0]?.where).toBeDefined()
		expect(reads[0]?.ids).toHaveLength(5)
	})

	it('keeps the earliest expiry, and none outside a recording', async () => {
		recordExpiry(new Date(1))
		const at = new Date('2030-01-01')
		const { expires } = await recording(async () => {
			recordExpiry(new Date('2031-01-01'))
			recordExpiry(at)
			recordExpiry(new Date('2032-01-01'))
		})
		expect(expires).toEqual(at)
		expect(await recording(async () => undefined)).not.toHaveProperty('expires')
		expect(() => recordExpiry(new Date(Number.NaN))).toThrow(
			'expires takes a valid date.',
		)
	})
})

describe('a live plan', () => {
	it('adds the read rule and every beforeFind, and ends its order with id', async () => {
		await seeded()
		const live = await livePlan(
			'Post',
			{ where: { title: { equals: 'a' } }, orderBy: { rank: 'desc' } },
			ada,
		)
		expect(live.orderBy.map(({ field }) => field)).toEqual(['rank', 'id'])
		const rows = await storedRows('Post', {})
		const open = rows.filter((row) => matches('Post', row, live.where))
		expect(open.map(({ title }) => title)).toEqual(['a'])
		await Post.update(
			{ where: { id: String(open[0]?.['id']) }, data: { draft: true } },
			M,
		)
		const draft = first(
			await storedRows('Post', {
				where: { id: { equals: String(open[0]?.['id']) } },
			}),
		)
		expect(matches('Post', draft, live.where)).toBe(false)
	})

	it('orders by id alone when no order is given', async () => {
		const live = await livePlan('Post', {}, master)
		expect(live).toMatchObject({
			where: undefined,
			rights: undefined,
			orderBy: [{ field: 'id', direction: 'asc' }],
		})
	})

	it('keeps the rights apart and plans the selection with its own rights', async () => {
		const live = await livePlan(
			'Post',
			{ select: { title: true, author: { select: { name: true } } } },
			ada,
		)
		expect(live.rights).toBeDefined()
		expect(live.where).toEqual(live.rights)
		expect(live.fields).toEqual(['id', 'title'])
		expect(live.include?.['author']?.where).toEqual({
			name: { not: 'Hidden' },
		})
	})

	it('plans a live row by a unique where', async () => {
		const live = await livePlan(
			'Post',
			{ where: { id: 'p' }, select: { title: true } },
			ada,
			true,
		)
		expect(live.where?.AND).toContainEqual({ id: { equals: 'p' } })
		await expect(
			livePlan('Post', { where: { title: 'a' } }, ada, true),
		).rejects.toThrow('where')
		expect(liveSchema().models.map(({ name }) => name)).toEqual([
			'Author',
			'Post',
			'Review',
		])
	})

	it('refuses what a live read does not take', async () => {
		await expect(livePlan('Post', { take: 2 }, ada)).rejects.toThrow('take')
	})

	it('needs a running application', async () => {
		await app.stop()
		await expect(livePlan('Post', {}, ada)).rejects.toThrow(
			'No application is running.',
		)
		expect(() => matches('Post', { id: 'x' }, undefined)).toThrow(
			'No application is running.',
		)
		await app.start()
	})
})

describe('a filter tested in memory', () => {
	it('takes the conditions on the row alone', () => {
		expect(inMemory('Post', undefined)).toBe(true)
		const own: Filter = { title: { equals: 'a' }, rank: undefined }
		expect(inMemory('Post', own)).toBe(true)
		expect(inMemory('Post', { OR: [own, { NOT: [own] }] })).toBe(true)
		expect(inMemory('Post', { id: { in: ['x'] } })).toBe(true)
		const related: Filter = { author: { is: { name: { equals: 'Ada' } } } }
		expect(inMemory('Post', related)).toBe(false)
		expect(inMemory('Post', { AND: [own, related] })).toBe(false)
		expect(inMemory('Post', { _search: { search: 'a' } })).toBe(false)
	})

	it('agrees with findMany, nulls included', async () => {
		await seeded()
		const filters: Where[] = [
			{ rank: { gt: 0 } },
			{ rank: { equals: null } },
			{ NOT: { rank: { gt: 1 } } },
			{ title: { contains: 'b', mode: 'insensitive' } },
			{ OR: [{ rank: { in: [0, 4] } }, { title: { startsWith: 'B' } }] },
		]
		const rows = await storedRows('Post', {})
		for (const where of filters) {
			const found = await Post.findMany({ where }, M)
			const live = await livePlan('Post', { where }, master)
			const kept = rows.filter((row) => matches('Post', row, live.where))
			expect(kept.map(({ id }) => id)).toEqual(found.map(({ id }) => id))
		}
	})

	it('reads a relation by its stored key, as findMany does', async () => {
		const { id } = await Author.create({ data: { name: 'Ada' } }, M)
		const other = await Author.create({ data: { name: 'Bob' } }, M)
		for (const [text, author] of [
			['ada', { connect: { id } }],
			['bob', { connect: { id: other.id } }],
			['none', undefined],
		] as const) {
			await Review.create({ data: { text, author } }, M)
		}
		const rows = await storedRows('Review', {})
		const cases = [
			[{ is: { id } }, ['ada']],
			[{ is: null }, ['none']],
			[{ isNot: { id } }, ['bob', 'none']],
			[{ isNot: null }, ['ada', 'bob']],
			[{ is: { id: { in: [id, other.id] } }, isNot: { id } }, ['bob']],
		] as const
		for (const [author, texts] of cases) {
			const where = { author }
			const live = await livePlan('Review', { where }, master)
			expect(inMemory('Review', live.where)).toBe(true)
			const kept = rows.filter((row) => matches('Review', row, live.where))
			expect(kept.map(({ text }) => text)).toEqual(texts)
			const found = await Review.findMany({ where }, M)
			expect(found.map(({ text }) => text)).toEqual(texts)
		}
	})
})

type Ordered = NonNullable<
	NonNullable<Parameters<typeof Post.findMany>[0]>['orderBy']
>

/** The ids findMany finds by `orderBy`, then stored rows sorted by their keys. */
async function bothOrders(orderBy: Ordered): Promise<unknown[][]> {
	const live = await livePlan('Post', { orderBy }, master)
	const found = await Post.findMany({ orderBy }, M)
	const ids = found.map(({ id }) => id)
	const rows = (
		await storedRows('Post', { where: { id: { in: ids } } })
	).toReversed()
	const keyed = rows.map((row) => ({
		id: row.id,
		keys: sortKeys('Post', row, live.orderBy),
	}))
	keyed.sort((a, b) => compareKeys(a.keys, b.keys, live.orderBy))
	return [ids, keyed.map(({ id }) => id)]
}

const byId = (rows: readonly unknown[]) =>
	rows.toSorted((a, b) =>
		String(Reflect.get(Object(a), 'id')).localeCompare(
			String(Reflect.get(Object(b), 'id')),
		),
	)

describe('rows read for a live read', () => {
	it('read as findMany does, its rights checked on the stored rows', async () => {
		await seeded()
		const [draft, closed] = await Post.findMany({ take: 2 }, M)
		await Post.update(
			{ where: { id: draft?.id ?? '' }, data: { draft: true } },
			M,
		)
		await Post.update(
			{ where: { id: closed?.id ?? '' }, data: { open: false } },
			M,
		)
		const stored = await storedRows('Post', {})
		const rows = new Map(stored.map((row) => [row.id, row]))
		const ids = [...rows.keys()]
		const shapes = [
			{},
			{ select: { id: true, title: true } },
			{ omit: { title: true } },
		] as const
		for (const shape of shapes) {
			const reader = await liveReader('Post', shape, ada)
			const { result, reads } = await recording(async () => reader(ids, rows))
			expect(reads).toEqual([])
			expect(result).toHaveLength(3)
			const args = { ...shape, where: { id: { in: ids } } }
			expect(byId(result)).toEqual(byId(await Post.findMany(args, { as: ada })))
		}
	})

	it('read from the database when the rows alone cannot answer', async () => {
		await seeded()
		const stored = await storedRows('Post', {})
		const rows = new Map(stored.map((row) => [row.id, row]))
		const ids = [...rows.keys()]
		const shape = { include: { author: true } }
		const reader = await liveReader('Post', shape, ada)
		const { result, reads } = await recording(async () => reader(ids, rows))
		expect(reads.map(({ model }) => model)).toEqual(['Post', 'Author'])
		const args = { ...shape, where: { id: { in: ids } } }
		expect(byId(result)).toEqual(byId(await Post.findMany(args, { as: ada })))
		expect(await reader(ids)).toEqual(result)
		expect(await reader([])).toEqual([])
	})

	it('keep a row whose rule holds when its relation is hidden from the caller', async () => {
		const hidden = await Author.create({ data: { name: 'Hidden' } }, M)
		const other = await Author.create({ data: { name: 'Ada' } }, M)
		const kept = await Review.create(
			{ data: { text: 'kept', author: { connect: { id: hidden.id } } } },
			M,
		)
		const refused = await Review.create(
			{ data: { text: 'refused', author: { connect: { id: other.id } } } },
			M,
		)
		reviewed = hidden.id
		const stored = await storedRows('Review', {})
		const rows = new Map(stored.map((row) => [row.id, row]))
		const shape = {
			select: { id: true, text: true, author: { select: { name: true } } },
		}
		const reader = await liveReader('Review', shape, ada)
		const ids = [kept.id, refused.id]
		const found = await reader(ids, rows, new SharedReads())
		const args = { ...shape, where: { id: { in: ids } } }
		expect(found).toEqual(await Review.findMany(args, { as: ada }))
		expect(found).toEqual([{ id: kept.id, text: 'kept', author: null }])
		// Without the stored rows, the read itself checks the rule.
		expect(await reader(ids, undefined, new SharedReads())).toEqual(found)
	})

	it('run beforeFind once, when planned', async () => {
		await seeded()
		const stored = await storedRows('Post', {})
		const rows = new Map(stored.map((row) => [row.id, row]))
		const before = narrowed
		const reader = await liveReader('Post', {}, ada)
		expect(narrowed).toBe(before + 1)
		await reader([...rows.keys()], rows)
		await reader([...rows.keys()])
		expect(narrowed).toBe(before + 1)
	})
})

describe('sort keys', () => {
	it('order stored rows as findMany does', async () => {
		await seeded()
		const orders: Ordered[] = [
			{ title: 'asc' },
			{ rank: 'desc' },
			[{ rank: { sort: 'asc', nulls: 'first' } }, { title: 'desc' }],
		]
		for (const orderBy of orders) {
			const [found, sorted] = await bothOrders(orderBy)
			expect(sorted).toEqual(found)
		}
	})

	it('refuse an order that reads another row', async () => {
		await seeded()
		const live = await livePlan(
			'Post',
			{ orderBy: { author: { name: 'asc' } } },
			master,
		)
		const row = first(await storedRows('Post', {}))
		expect(() => sortKeys('Post', row, live.orderBy)).toThrow(
			'The order by name reads another row.',
		)
	})
})
