// The copies a filter's nested `oneOf`s write (D-494): each `is` and `isNot`
// of a `oneOf` takes its operand once per kind, so nested ones multiply.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { allow, defineApp, defineModel, master, memory } from './index.ts'

const Post = defineModel({
	name: 'Post',
	fields: (f) => ({
		title: f.string(),
		notes: f.many(() => Note, { inverse: 'on' }),
	}),
}).with({ access: allow.public })
const Photo = defineModel({
	name: 'Photo',
	fields: (f) => ({
		title: f.string(),
		notes: f.many(() => Note, { inverse: 'on' }),
	}),
}).with({ access: allow.public })
const Note = defineModel({
	name: 'Note',
	fields: (f) => ({
		body: f.string(),
		on: f.oneOf({ post: () => Post, photo: () => Photo }),
	}),
}).with({ access: allow.public })

type Where = NonNullable<
	NonNullable<Parameters<typeof Note.findMany>[0]>['where']
>

/** Notes on a row that has a note on a row, `levels` times. */
function shared(levels: number, key: 'is' | 'isNot' = 'is'): Where {
	let where: Where = { body: 'a' }
	for (let level = 0; level < levels; level += 1) {
		where = { on: { [key]: { notes: { some: where } } } }
	}
	return where
}

/** The same filter, each level naming its kind. */
function named(levels: number): Where {
	let where: Where = { body: 'a' }
	for (let level = 0; level < levels; level += 1) {
		where = { on: { post: { is: { notes: { some: where } } } } }
	}
	return where
}

const either = (count: number): Where => ({
	OR: Array.from({ length: count }, () => shared(2)),
})

let app: ReturnType<typeof defineApp> | undefined
beforeAll(async () => {
	app = defineApp({ database: memory(), models: [Post, Photo, Note] })
	await app.start()
	await Post.create({
		data: { title: 'p', notes: { create: [{ body: 'a' }] } },
	})
})
afterAll(async () => app?.stop())

const refused = {
	code: 'INVALID_QUERY',
	message: expect.stringMatching(
		/^where\..*: the filter's nested oneOf is and isNot write more than 250 filters, one per kind each\. Name a kind instead\.$/u,
	) as unknown,
}

describe('a filter of nested oneOfs', () => {
	// Two kinds, two filters a level: 2 x (4 + 8 + 16 + 32 + 64) = 248.
	it('writes 250 copies at most', async () => {
		await expect(Note.findMany({ where: shared(6) })).resolves.toHaveLength(1)
		await expect(Note.findMany({ where: shared(7) })).rejects.toMatchObject(
			refused,
		)
	})

	it('refuses isNot, and Master, as it does is', async () => {
		await expect(
			Note.findMany({ where: shared(7, 'isNot') }, { as: master }),
		).rejects.toMatchObject(refused)
	})

	it('counts the copies of the whole filter', async () => {
		// Eight a branch: 31 make 248, 32 make 256.
		await expect(Note.findMany({ where: either(31) })).resolves.toHaveLength(1)
		await expect(Note.findMany({ where: either(32) })).rejects.toMatchObject(
			refused,
		)
	})

	it('takes any number of oneOfs side by side, or that name a kind', async () => {
		const OR = Array.from({ length: 300 }, () => shared(1))
		await expect(Note.findMany({ where: { OR } })).resolves.toHaveLength(1)
		await expect(Note.findMany({ where: named(10) })).resolves.toHaveLength(1)
	})
})
