import { afterAll, beforeAll, expect, it } from 'vitest'
import { allow, defineApp, defineModel, master, memory } from './index.ts'

const Post = defineModel({
	name: 'Post',
	fields: (f) => ({ title: f.string() }),
}).with({ access: allow.public })
const Photo = defineModel({
	name: 'Photo',
	fields: (f) => ({ title: f.string() }),
}).with({ access: allow.public })
const Comment = defineModel({
	name: 'Comment',
	fields: (f) => ({
		state: f.string(),
		target: f.oneOf({ post: () => Post, photo: () => Photo }),
	}),
}).with({ access: allow.public })
const Ruled = defineModel({
	name: 'Ruled',
	fields: (f) => ({
		state: f.string(),
		target: f.oneOf({ post: () => Post, photo: () => Photo }),
	}),
}).with({
	access: {
		read: ({ where }) =>
			where({ OR: [{ state: 'public' }], target: { is: { title: 'a' } } }),
		write: allow.public,
	},
})

const app = defineApp({
	database: memory(),
	models: [Post, Photo, Comment, Ruled],
})
const OR = [{ state: 'public' }, { state: 'shared' }]
const states = (rows: readonly { readonly state: string }[]) =>
	rows.map(({ state }) => state)

beforeAll(async () => {
	await app.start()
	const { id } = await Post.create({ data: { title: 'a' } }, { as: master })
	for (const state of ['public', 'secret']) {
		const data = { state, target: { connect: { post: { id } } } }
		await Comment.create({ data }, { as: master })
		await Ruled.create({ data }, { as: master })
	}
})
afterAll(() => app.stop())

it('keeps an OR beside a filter on every kind of a oneOf', async () => {
	const where = { OR, target: { is: { title: 'a' } } }
	expect(states(await Comment.findMany({ where }))).toEqual(['public'])
	const { count } = await Comment.deleteMany({ where }, { as: master })
	expect(count).toBe(1)
	const left = await Comment.findMany({})
	expect(states(left)).toEqual(['secret'])
})

it('keeps the OR of a read rule beside a filter on every kind', async () => {
	expect(states(await Ruled.findMany({}))).toEqual(['public'])
})
