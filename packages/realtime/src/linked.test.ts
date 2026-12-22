// What a live list reaches through its relations (D-154 points 9 and 10): a
// many-to-many link that gives a right below its first level, and the fields
// that order a nested list, which its client may not select.
import { asUser } from '@ultimabase/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginTypes } from 'ultimabase'
import {
	defineApp,
	defineModel,
	definePlugin,
	master,
	memory,
} from 'ultimabase'
import type { LiveMessage, Realtime, RealtimeApi } from './index.ts'
import { realtime, realtimePlugin } from './index.ts'

const M = { as: master }

const User = defineModel({
	name: 'User',
	fields: (f) => ({
		name: f.string(),
		teams: f.many(() => Team, { inverse: 'members' }),
		docs: f.many(() => Doc, { inverse: 'author' }),
	}),
	use: [realtime()],
}).with({ access: { read: () => true } })
const Team = defineModel({
	name: 'Team',
	fields: (f) => ({
		name: f.string(),
		members: f.many(() => User, { inverse: 'teams' }),
		docs: f.many(() => Doc, { inverse: 'team' }),
	}),
	use: [realtime()],
}).with({ access: { read: () => true } })
/** A user reads the documents of their teams. */
const Doc = defineModel({
	name: 'Doc',
	fields: (f) => ({
		title: f.string(),
		rank: f.number({ integer: true }),
		team: f.one(() => Team),
		author: f.one(() => User),
	}),
	use: [realtime()],
}).with({
	access: {
		read: ({ caller, where }) => {
			if (caller.kind !== 'user') return caller.kind === 'master'
			const { id } = caller.user
			return where({ team: { is: { members: { some: { id } } } } })
		},
	},
})

interface Watching extends PluginTypes {
	readonly name: 'watching'
	readonly requires: Realtime
}
let api: RealtimeApi | undefined
const watching = definePlugin<Watching>({
	name: 'watching',
	manifest: {
		name: 'watching',
		version: '1.0.0',
		peerDependencies: { ultimabase: '*' },
	},
	requires: { realtime: realtimePlugin },
	api: ({ plugins }) => {
		api = plugins.realtime
	},
	identify: async (request) =>
		asUser({ id: request.headers.get('authorization') ?? '' }),
})

let app: ReturnType<typeof defineApp>
let ada: { readonly id: string }
let zoe: { readonly id: string }
let team: { readonly id: string }

/** A document of the team, by `author`. */
const written = async (title: string, rank: number, author: { id: string }) => {
	const data = { title, rank, team: { connect: team } }
	return Doc.create({ data: { ...data, author: { connect: author } } }, M)
}
/** Follows `model` as ada; the messages it gets. */
const followed = async (model: string, args: object) => {
	if (api === undefined) throw new Error('No realtime API.')
	// The writes that came before are flushed first.
	await new Promise((done) => setTimeout(done, 150))
	const headers = { authorization: ada.id }
	const viewer = await api.connect(
		new Request('http://localhost/', { headers }),
	)
	const seen: LiveMessage[] = []
	await viewer.list(model, args, (message) => seen.push(message))
	return seen
}

beforeEach(async () => {
	app = defineApp({
		database: memory(),
		models: [User, Team, Doc],
		plugins: [realtimePlugin(), watching.plugin()],
	})
	await app.start()
	ada = { id: (await User.create({ data: { name: 'ada' } }, M)).id }
	zoe = { id: (await User.create({ data: { name: 'zoe' } }, M)).id }
	const data = { name: 'One', members: { connect: [ada] } }
	team = { id: (await Team.create({ data }, M)).id }
})
afterEach(async () => app.stop())

describe('a right a many-to-many link gives', () => {
	it.each([
		[
			'the team',
			async () =>
				Team.update(
					{ where: team, data: { members: { disconnect: [ada] } } },
					M,
				),
		],
		[
			'the user',
			async () =>
				User.update({ where: ada, data: { teams: { disconnect: [team] } } }, M),
		],
	])('is lost with the link, unlinked from %s', async (_, unlink) => {
		const { id } = await written('secret', 1, zoe)
		const seen = await followed('Doc', { first: 5, select: { title: true } })
		expect(seen).toMatchObject([{ kind: 'reset', rows: [{ id }] }])
		await unlink()
		await vi.waitFor(() => expect(seen).toHaveLength(2))
		expect(seen[1]).toMatchObject({ changes: [{ remove: id, gone: true }] })
	})
})

describe('a list filtered by the rows that name it', () => {
	it('loses the row that one of them left for another', async () => {
		const other = await Team.create({ data: { name: 'Two' } }, M)
		const { id } = await written('moves', 1, ada)
		const where = { docs: { some: { title: 'moves' } } }
		const seen = await followed('Team', { first: 5, where })
		expect(seen).toMatchObject([{ rows: [{ id: team.id }] }])
		const data = { team: { connect: { id: other.id } } }
		await Doc.update({ where: { id }, data }, M)
		await vi.waitFor(() => expect(seen).toHaveLength(2))
		// Ada is not in the other team: the document gives her no other row.
		expect(seen[1]).toMatchObject({
			changes: [{ remove: team.id, gone: false }],
		})
	})
})

describe('a nested list ordered by a field its client does not select', () => {
	it.each([
		[
			'its own',
			{ rank: 'asc' },
			async (id: string) => Doc.update({ where: { id }, data: { rank: 9 } }, M),
		],
		[
			'of a relation',
			{ author: { name: 'asc' } },
			async () => User.update({ where: ada, data: { name: 'zz' } }, M),
		],
		[
			'of a relation, which the row changes',
			{ author: { name: 'asc' } },
			async (id: string) => {
				const last = await User.create({ data: { name: 'zz' } }, M)
				const data = { author: { connect: { id: last.id } } }
				await Doc.update({ where: { id }, data }, M)
			},
		],
	])('follows it: %s', async (_, orderBy, move) => {
		const first = await written('first', 1, ada)
		const second = await written('second', 2, zoe)
		const docs = { select: { title: true }, orderBy, take: 1 }
		const seen = await followed('Team', { first: 5, select: { docs } })
		expect(seen).toMatchObject([{ rows: [{ docs: [{ id: first.id }] }] }])
		await move(first.id)
		await vi.waitFor(() => expect(seen).toHaveLength(2))
		expect(seen[1]).toMatchObject({
			changes: [{ upsert: { docs: [{ id: second.id, title: 'second' }] } }],
		})
	})
})
