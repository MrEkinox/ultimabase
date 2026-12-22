import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { allow, defineApp, defineModel, master, memory } from './index.ts'

const User = defineModel({
	name: 'User',
	fields: (f) => ({ name: f.string() }),
}).with({ access: allow.private })
const Team = defineModel({
	name: 'Team',
	fields: (f) => ({ posts: f.many(() => Post, { inverse: 'team' }) }),
}).with({ access: allow.public })
const Post = defineModel({
	name: 'Post',
	fields: (f) => ({
		state: f.string(),
		team: f.one(() => Team),
		reviewer: f.one(() => User, { optional: true }),
		subject: f.oneOf(
			{ user: () => User, team: () => Team },
			{ optional: true },
		),
		// Each is public until its relation is set.
		draft: f.string().with({
			access: { read: ({ record }) => record['reviewer'] === null },
		}),
		note: f.string().with({
			access: { read: ({ record }) => record['subject'] === null },
		}),
		secret: f.string().with({
			access: { read: ({ record }) => record['state'] === 'open' },
		}),
		copy: f.virtual(z.string(), { needs: ['secret'] }),
		plain: f.virtual(z.string(), { needs: ['state'] }),
	}),
}).with({
	access: allow.public,
	virtuals: {
		copy: { run: ({ record }) => `copy of ${record.secret}` },
		plain: { run: ({ record }) => record.state },
	},
})

const Closed = defineModel({
	name: 'Closed',
	fields: (f) => ({
		rank: f.number(),
		open: f.boolean(),
		target: f
			.oneOf({ user: () => User, team: () => Team }, { optional: true })
			.with({ access: { read: () => false } }),
	}),
}).with({
	access: {
		read: ({ where }) => where({ open: true }),
		write: allow.private,
	},
})

const database = memory()
const app = defineApp({ database, models: [User, Team, Post, Closed] })
const as = { kind: 'anonymous' } as const
let id = ''
let empty = ''

beforeAll(async () => {
	await app.start()
	const user = await User.create({ data: { name: 'u' } }, { as: master })
	const team = await Team.create({ data: {} }, { as: master })
	const shared = {
		draft: 'DRAFT',
		note: 'NOTE',
		secret: 'SECRET',
		team: { connect: { id: team.id } },
	}
	const set = await Post.create(
		{
			data: {
				...shared,
				state: 'closed',
				reviewer: { connect: { id: user.id } },
				subject: { connect: { user: { id: user.id } } },
			},
		},
		{ as: master },
	)
	const unset = await Post.create(
		{ data: { ...shared, state: 'open' } },
		{ as: master },
	)
	id = set.id
	empty = unset.id
})
afterAll(() => app.stop())
beforeEach(() => vi.restoreAllMocks())

it('gives a field rule the key of an included row the caller cannot read', async () => {
	const select = { draft: true, reviewer: true } as const
	expect(await Post.findUnique({ where: { id }, select }, { as })).toEqual({
		reviewer: null,
	})
	expect(
		await Post.findUnique({ where: { id: empty }, select }, { as }),
	).toEqual({ draft: 'DRAFT', reviewer: null })
})

it('gives a field rule the key of an included oneOf', async () => {
	const select = { note: true, subject: true } as const
	const hidden = await Post.findUnique({ where: { id }, select }, { as })
	expect(hidden).not.toHaveProperty('note')
	expect(
		await Post.findUnique({ where: { id: empty }, select }, { as }),
	).toHaveProperty('note', 'NOTE')
})

it('hides a virtual whose need the whole record hides', async () => {
	const rows = await Post.findMany(
		{ select: { copy: true }, orderBy: { state: 'asc' } },
		{ as },
	)
	expect(rows).toContainEqual({ copy: 'copy of SECRET' })
	expect(JSON.stringify(rows).match(/SECRET/g)).toHaveLength(1)
})

it('reads no key again when no rule of the query needs it', async () => {
	const find = vi.spyOn(database, 'find')
	await Post.findMany({ select: { plain: true, reviewer: true } }, { as })
	expect(find).toHaveBeenCalledTimes(1)
})

it('reads no key again for a oneOf one kind of which is shown', async () => {
	const { id: team } = await Team.create({ data: {} }, { as: master })
	const { id: shown } = await Post.create(
		{
			data: {
				state: 'team',
				draft: 'd',
				note: 'n',
				secret: 's',
				team: { connect: { id: team } },
				subject: { connect: { team: { id: team } } },
			},
		},
		{ as: master },
	)
	const find = vi.spyOn(database, 'find')
	const select = { note: true, subject: true } as const
	const row = await Post.findUnique({ where: { id: shown }, select }, { as })
	expect(row).toMatchObject({ subject: { kind: 'team' } })
	expect(row).not.toHaveProperty('note')
	expect(find).toHaveBeenCalledTimes(1)
})

it('gives it to the rows of a relation, an update and a delete', async () => {
	const select = { draft: true, reviewer: true } as const
	const [team] = await Team.findMany(
		{ select: { posts: { select, where: { id } } } },
		{ as },
	)
	expect(team).toEqual({ posts: [{ reviewer: null }] })
	const data = { state: 'closed' }
	expect(await Post.update({ where: { id }, data, select }, { as })).toEqual({
		reviewer: null,
	})
	expect(await Post.delete({ where: { id }, select }, { as })).toEqual({
		reviewer: null,
	})
})

it('refuses a cursor on a row the caller cannot read', async () => {
	const ids: string[] = []
	for (const [rank, open] of [true, false, true].entries()) {
		const row = await Closed.create({ data: { rank, open } }, { as: master })
		ids.push(row.id)
	}
	const after = (at: number) =>
		Closed.findMany(
			{
				cursor: { id: ids[at] ?? '' },
				orderBy: { rank: 'asc' },
				select: { rank: true },
			},
			{ as },
		)
	expect(await after(0)).toEqual([{ rank: 0 }, { rank: 2 }])
	expect(await after(1)).toEqual([])
})

it('refuses a filter on a oneOf the caller cannot read', async () => {
	await expect(
		Closed.findMany({ where: { target: { kind: 'user' } } }, { as }),
	).rejects.toThrow('Closed.target has a read rule; only Master filters on it.')
})
