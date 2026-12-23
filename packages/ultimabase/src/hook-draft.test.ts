// What a `beforeCreate` hook finds in its draft (D-67, D-279): the fields a
// default has set are typed as set, and they are set on every path. A
// `before*` hook reads each value as validation gave it (D-412).
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	expectTypeOf,
	it,
} from 'vitest'
import { z } from 'zod'
import { defineApp, defineModel, master, memory } from './index.ts'

const M = { as: master }
const seen: unknown[] = []

const Account = defineModel({
	name: 'Account',
	fields: (f) => ({
		locale: f.enumOf(['fr', 'en'], { default: 'fr' }),
		nick: f.string({ optional: true, default: 'anon' }),
		code: f.string({ default: () => 'a' }),
		maybe: f.string({ optional: true, default: () => undefined }),
		tags: f.string({ list: true, default: ['x'] }),
		languages: f.enumOf(['fr', 'en', 'de'], { list: true }),
		title: f.string({ unique: true }),
	}),
}).with({
	hooks: {
		beforeCreate: ({ data }) => {
			expectTypeOf(data.locale).toEqualTypeOf<'fr' | 'en'>()
			expectTypeOf(data.nick).toEqualTypeOf<string | null>()
			expectTypeOf(data.code).toEqualTypeOf<string>()
			expectTypeOf(data.tags).toEqualTypeOf<readonly string[]>()
			// A default's function may return nothing, and a list without a
			// default is left to the hook.
			expectTypeOf(data.maybe).toEqualTypeOf<string | null | undefined>()
			expectTypeOf(data.languages).toEqualTypeOf<
				readonly ('fr' | 'en' | 'de')[] | undefined
			>()
			seen.push({ ...data })
			if (data.languages === undefined) data.languages = [data.locale]
		},
	},
})

// A schema that transforms: the caller sends a word, the hooks read its
// length, as the record will.
const Word = defineModel({
	name: 'Word',
	fields: (f) => ({
		size: f.json({ validate: z.string().transform((word) => word.length) }),
	}),
}).with({
	hooks: {
		beforeCreate: ({ data }) => {
			expectTypeOf(data.size).toEqualTypeOf<number>()
			seen.push(data.size)
		},
		beforeUpdate: ({ data }) => {
			expectTypeOf(data.size).toEqualTypeOf<number | undefined>()
			seen.push(data.size)
		},
	},
})

describe('a beforeCreate draft', () => {
	let app: ReturnType<typeof defineApp>
	beforeEach(async () => {
		seen.length = 0
		app = defineApp({ database: memory(), models: [Account] })
		await app.start()
	})
	afterEach(() => app.stop())

	it('holds the defaults on a create, and the hook reads them', async () => {
		const made = await Account.create({ data: { title: 't' } }, M)
		expect(seen[0]).toMatchObject({ locale: 'fr', nick: 'anon', code: 'a' })
		expect(made.languages).toEqual(['fr'])
	})

	it('takes an undefined value as absent', async () => {
		await Account.create(
			{ data: { title: 't', locale: undefined, nick: undefined } },
			M,
		)
		expect(seen[0]).toMatchObject({ locale: 'fr', nick: 'anon' })
	})

	it('holds them on createMany and upsert', async () => {
		await Account.createMany({ data: [{ title: 'a' }] }, M)
		expect(seen[0]).toMatchObject({ locale: 'fr' })
		await Account.upsert(
			{
				where: { title: 'b' },
				create: { title: 'b' },
				update: {},
			},
			M,
		)
		expect(seen[1]).toMatchObject({ locale: 'fr' })
	})
})

it('keeps a json default as declared when a hook changes it', async () => {
	const Team = defineModel({
		name: 'Team',
		fields: (f) => ({ name: f.string(), meta: f.json({ default: {} }) }),
	}).with({
		hooks: {
			beforeCreate: ({ data }) => {
				if (data.name === 'first') Object.assign(Object(data.meta), { vip: 1 })
			},
		},
	})
	const app = defineApp({ database: memory(), models: [Team] })
	await app.start()
	try {
		const first = await Team.create({ data: { name: 'first' } }, M)
		const next = await Team.create({ data: { name: 'next' } }, M)
		expect([first.meta, next.meta]).toStrictEqual([{ vip: 1 }, {}])
	} finally {
		await app.stop()
	}
})

/** Adds to `list` in place, which its type does not let a hook do. */
const add = (list: unknown, value: string): void => {
	if (Array.isArray(list)) list.push(value)
}

describe('the values a before* hook changes in place', () => {
	const Entry = defineModel({
		name: 'Entry',
		fields: (f) => ({
			name: f.string({ unique: true }),
			tags: f.string({ list: true, default: ['base'] }),
			meta: f.json({ optional: true }),
			at: f.dateTime({ optional: true }),
		}),
	}).with({
		hooks: {
			beforeCreate: ({ data }) => add(data.tags, data.name),
			beforeUpdate: ({ data, record }) => {
				add(data.tags, record.name)
				if (data.meta) Object.assign(Object(data.meta), { by: record.name })
				data.at?.setUTCDate(record.name === 'a' ? 10 : 20)
			},
		},
	})
	let app: ReturnType<typeof defineApp>
	beforeEach(async () => {
		app = defineApp({ database: memory(), models: [Entry] })
		await app.start()
		for (const name of ['a', 'b']) await Entry.create({ data: { name } }, M)
	})
	afterEach(async () => app.stop())
	const entries = async () =>
		Entry.findMany(
			{
				orderBy: { name: 'asc' },
				select: { tags: true, meta: true, at: true },
			},
			M,
		)

	it('keeps a list default as declared', async () => {
		expect((await entries()).map(({ tags }) => tags)).toStrictEqual([
			['base', 'a'],
			['base', 'b'],
		])
	})

	it('are those of its row in updateMany, and never the caller’s', async () => {
		const data = {
			tags: ['s'],
			meta: { by: 'me' },
			at: new Date('2026-01-01T00:00:00Z'),
		}
		await Entry.updateMany({ data }, M)
		expect(await entries()).toStrictEqual([
			{
				tags: ['s', 'a'],
				meta: { by: 'a' },
				at: new Date('2026-01-10T00:00:00Z'),
			},
			{
				tags: ['s', 'b'],
				meta: { by: 'b' },
				at: new Date('2026-01-20T00:00:00Z'),
			},
		])
		expect(data).toStrictEqual({
			tags: ['s'],
			meta: { by: 'me' },
			at: new Date('2026-01-01T00:00:00Z'),
		})
	})

	it('add to a list the write pushes to, in each update', async () => {
		const data = { tags: { push: 'p' } }
		await Entry.update({ where: { name: 'a' }, data }, M)
		await Entry.updateMany({ where: { name: 'b' }, data }, M)
		expect((await entries()).map(({ tags }) => tags)).toStrictEqual([
			['base', 'a', 'p', 'a'],
			['base', 'b', 'p', 'b'],
		])
	})
})

describe('a before* draft', () => {
	let app: ReturnType<typeof defineApp>
	beforeEach(async () => {
		seen.length = 0
		app = defineApp({ database: memory(), models: [Word] })
		await app.start()
	})
	afterEach(() => app.stop())

	it('holds the values validation gave, not the ones sent', async () => {
		const { id } = await Word.create({ data: { size: 'abc' } }, M)
		await Word.update({ where: { id }, data: { size: 'hello' } }, M)
		expect(seen).toStrictEqual([3, 5])
	})
})
