// An update of nothing (D-505): the rows as they are, no hook, and the
// update rules still checked. `upsert.test.ts` covers the empty upsert.
import { asUser } from '@ultimabase/testing'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
	allow,
	defineApp,
	defineModel,
	master,
	memory,
	transaction,
} from './index.ts'

const M = { as: master }
const ada = { as: asUser({ id: 'ada' }) }
const bob = { as: asUser({ id: 'bob' }) }
const log: string[] = []

const hooks = (name: string) => ({
	beforeUpdate: () => {
		log.push(`${name} before`)
	},
	afterUpdate: () => {
		log.push(`${name} after`)
	},
	afterUpdateCommit: () => {
		log.push(`${name} commit`)
	},
})

/** Its update rule returns a filter, without reading the row. */
const Page = defineModel({
	name: 'Page',
	fields: (f) => ({
		slug: f.string({ unique: true }),
		owner: f.string({ default: 'ada' }),
		views: f.number({ default: 0 }),
		lines: f.many(() => Line, { inverse: 'page' }),
		cover: f.one(() => Cover, { optional: true }),
	}),
}).with({
	access: {
		read: allow.public,
		update: ({ caller, where }) =>
			where({ owner: caller.kind === 'user' ? caller.user.id : '' }),
	},
	hooks: hooks('page'),
})

/** Its update rule reads the row. */
const Line = defineModel({
	name: 'Line',
	fields: (f) => ({
		text: f.string(),
		owner: f.string({ default: 'ada' }),
		page: f.one(() => Page, { optional: true }),
	}),
}).with({
	access: {
		read: allow.public,
		update: ({ caller, record, value }) => {
			log.push(`line rule ${Object.keys(value).length}`)
			return caller.kind === 'user' && record.owner === caller.user.id
		},
	},
	hooks: hooks('line'),
})

const Cover = defineModel({
	name: 'Cover',
	fields: (f) => ({
		url: f.string(),
		marks: f.many(() => Mark, { inverse: 'cover' }),
	}),
}).with({ access: { read: allow.public, update: allow.public } })

const Mark = defineModel({
	name: 'Mark',
	fields: (f) => ({ cover: f.one(() => Cover) }),
})

let app: ReturnType<typeof defineApp>
beforeEach(async () => {
	app = defineApp({ database: memory(), models: [Page, Line, Cover, Mark] })
	await app.start()
	await Page.create(
		{
			data: {
				slug: 'news',
				lines: { create: [{ text: 'a' }, { text: 'b', owner: 'bob' }] },
				cover: { create: { url: 'x' } },
			},
		},
		M,
	)
	await Page.create({ data: { slug: 'old', owner: 'bob' } }, M)
	log.length = 0
})
afterEach(async () => app.stop())

const where = { slug: 'news' }
const include = { lines: { orderBy: { text: 'asc' } }, cover: true } as const
const pages = async () => Page.findMany({ include, orderBy: { id: 'asc' } }, M)
const lines = async () => Line.findMany({ orderBy: { id: 'asc' } }, M)
/** An empty update of one line of the page. */
const nested = (id: string) => ({
	where,
	data: { lines: { update: [{ where: { id }, data: {} }] } },
})
const denied = { code: 'ACCESS_DENIED' }
const missing = { code: 'NOT_FOUND' }

describe.each([
	['alone', async <R>(run: () => Promise<R>) => run()],
	['in a transaction', async <R>(run: () => Promise<R>) => transaction(run)],
] as const)('an update of nothing, %s', (_, within) => {
	it('returns the row of `update` as it is, without the hooks', async () => {
		const before = await pages()
		const [news] = before
		for (const data of [
			{},
			{ views: undefined },
			{ views: { increment: undefined } },
		]) {
			for (const as of [M, ada]) {
				expect(
					await within(async () => Page.update({ where, data, include }, as)),
				).toStrictEqual(news)
			}
		}
		expect(log).toStrictEqual([])
		expect(await pages()).toStrictEqual(before)
	})

	it('counts and returns the rows of a bulk update as they are', async () => {
		const before = await pages()
		const [news, old] = before
		expect(
			await within(async () => Page.updateMany({ data: {} }, M)),
		).toStrictEqual({ count: 2 })
		expect(
			await within(async () =>
				Page.updateMany({ where: { owner: 'ada' }, data: {} }, ada),
			),
		).toStrictEqual({ count: 1 })
		expect(
			await within(async () =>
				Page.updateManyAndReturn({ data: {}, include }, M),
			),
		).toStrictEqual([news, old])
		const own = { where: { owner: 'ada' }, data: {} }
		expect(
			await within(async () =>
				Page.updateManyAndReturn({ ...own, include }, ada),
			),
		).toStrictEqual([news])
		expect(
			await within(async () =>
				Page.updateManyAndReturn({ ...own, select: { slug: true } }, ada),
			),
		).toStrictEqual([where])
		const none = { where: { owner: 'zoe' }, data: {}, include }
		expect(
			await within(async () => Page.updateManyAndReturn(none, ada)),
		).toStrictEqual([])
		expect(log).toStrictEqual([])
		expect(await pages()).toStrictEqual(before)
	})

	it('fails on a missing row', async () => {
		const gone = { where: { slug: 'gone' }, data: {} }
		for (const as of [M, ada]) {
			await expect(
				within(async () => Page.update(gone, as)),
			).rejects.toMatchObject(missing)
		}
		const filtered = { where: { ...where, owner: 'bob' }, data: {} }
		await expect(
			within(async () => Page.update(filtered, M)),
		).rejects.toMatchObject(missing)
	})

	it('is refused by the update rule, for all the rows', async () => {
		await expect(
			within(async () => Page.update({ where, data: {} }, bob)),
		).rejects.toMatchObject(denied)
		await expect(
			within(async () => Page.updateMany({ data: {} }, ada)),
		).rejects.toMatchObject(denied)
		// A rule that reads the row sees an empty value.
		await expect(
			within(async () => Line.updateManyAndReturn({ data: {} }, ada)),
		).rejects.toMatchObject(denied)
		const own = { where: { owner: 'ada' }, data: {} }
		log.length = 0
		expect(await within(async () => Line.updateMany(own, ada))).toStrictEqual({
			count: 1,
		})
		expect(log).toStrictEqual(['line rule 0'])
	})

	it('leaves the row of a nested update as it is', async () => {
		const before = await lines()
		const covers = await Cover.findMany({}, M)
		const [line, other] = before
		const id = line?.id ?? ''
		const news = await within(async () =>
			Page.update(
				{
					where,
					data: {
						lines: { update: [{ where: { id }, data: {} }] },
						cover: { update: {} },
					},
					include,
				},
				ada,
			),
		)
		expect(news.lines).toStrictEqual(before)
		expect(log).toStrictEqual([
			'page before',
			'line rule 0',
			'page after',
			'page commit',
		])
		expect(await lines()).toStrictEqual(before)
		expect(await Cover.findMany({}, M)).toStrictEqual(covers)
		await expect(
			within(async () => Page.update(nested(other?.id ?? ''), ada)),
		).rejects.toMatchObject(denied)
		await expect(
			within(async () => Page.update(nested('gone'), ada)),
		).rejects.toMatchObject(missing)
		// The filter of the nested row's rule is checked too.
		const own = { where: { id: other?.id ?? '' } }
		const through = { ...own, data: { page: { update: {} } } }
		await expect(
			within(async () => Line.update(through, bob)),
		).rejects.toMatchObject(denied)
	})

	it('tells a nested update of nothing from one of a relation', async () => {
		const update = async (data: object) =>
			within(async () =>
				Page.update({ where, data: { cover: { update: data } } }, M),
			)
		const covers = await Cover.findMany({}, M)
		await update({ url: undefined })
		expect(await Cover.findMany({}, M)).toStrictEqual(covers)
		await update({ marks: { create: [{}] } })
		expect(await Mark.count({}, M)).toBe(1)
	})
})
