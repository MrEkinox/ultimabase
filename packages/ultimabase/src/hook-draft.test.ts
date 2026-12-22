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
