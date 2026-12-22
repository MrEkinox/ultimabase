// D-492: a caller whose user row changed, under the same plan, gets only the
// rows it now reads otherwise.
import { asUser } from '@ultimabase/testing'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Caller, PluginTypes } from 'ultimabase'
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
const roleOf = (caller: Caller): unknown =>
	caller.kind === 'user' && 'role' in caller.user ? caller.user.role : undefined

const Member = defineModel({
	name: 'Member',
	fields: (f) => ({ role: f.string(), seenAt: f.number() }),
})
/** Readers read the note of `b` alone, and only admins a hidden draft. */
const Draft = defineModel({
	name: 'Draft',
	use: [realtime()],
	fields: (f) => ({
		title: f.string(),
		hidden: f.boolean({ default: false }),
		note: f.string({ optional: true }).with({
			access: {
				read: ({ caller, record }) =>
					roleOf(caller) !== 'reader' || record['title'] === 'b',
			},
		}),
	}),
}).with({
	access: {
		read: ({ caller, where }) =>
			roleOf(caller) === 'admin' || where({ hidden: false }),
	},
})

interface Following extends PluginTypes {
	readonly name: 'following'
	readonly requires: Realtime
}
let api: RealtimeApi | undefined
/** Every request is the only member's, as stored now. */
const following = definePlugin<Following>({
	name: 'following',
	manifest: {
		name: 'following',
		version: '1.0.0',
		peerDependencies: { ultimabase: '*' },
	},
	requires: { realtime: realtimePlugin },
	api: ({ plugins }) => {
		api = plugins.realtime
	},
	identify: async () => {
		const member = await Member.findFirst({}, M)
		return member === null ? undefined : asUser(member)
	},
})

let app: ReturnType<typeof defineApp>
let member = ''
beforeEach(async () => {
	app = defineApp({
		database: memory(),
		models: [Member, Draft],
		plugins: [realtimePlugin(), following.plugin()],
	})
	await app.start()
	member = (await Member.create({ data: { role: 'reader', seenAt: 0 } }, M)).id
	await Draft.createMany(
		{
			data: [
				{ title: 'a', note: 'secret' },
				{ title: 'b' },
				{ title: 'c', hidden: true },
			],
		},
		M,
	)
})
afterEach(async () => app.stop())

const connected = async () => {
	if (api === undefined) throw new Error('No realtime API.')
	return api.connect(new Request('http://localhost/'))
}
type Viewer = Awaited<ReturnType<typeof connected>>

const change = async (data: { role?: string; seenAt?: number }) =>
	Member.update({ where: { id: member }, data }, M)

/** Once `viewer` was built again as the member holding `seenAt`. */
const builtAt = async (viewer: Viewer, seenAt: number): Promise<void> =>
	vi.waitFor(() => expect(viewer.caller).toMatchObject({ user: { seenAt } }))

/** A list of the drafts, by title, its first message left in. */
async function list(viewer: Viewer): Promise<LiveMessage[]> {
	const seen: LiveMessage[] = []
	await viewer.list(
		'Draft',
		{ first: 10, orderBy: { title: 'asc' }, totalCount: true },
		(message) => seen.push(message),
	)
	await vi.waitFor(() => expect(seen).toHaveLength(1))
	return seen
}

it('sends nothing for a change no rule reads', async () => {
	const viewer = await connected()
	const seen = await list(viewer)
	await change({ seenAt: 1 })
	await builtAt(viewer, 1)
	await Draft.create({ data: { title: 'd' } }, M)
	await vi.waitFor(() => expect(seen).toHaveLength(2))
	expect(seen[1]).toMatchObject({
		kind: 'changes',
		revision: 2,
		changes: [{ upsert: { title: 'd' } }],
		totalCount: 3,
	})
})

it('sends the rows a field rule now shows, then hides', async () => {
	const seen = await list(await connected())
	await change({ role: 'editor' })
	await vi.waitFor(() => expect(seen).toHaveLength(2))
	expect(seen[1]).toMatchObject({
		kind: 'changes',
		changes: [{ upsert: { title: 'a', note: 'secret' }, after: null }],
	})
	await change({ role: 'reader' })
	await vi.waitFor(() => expect(seen).toHaveLength(3))
	expect(seen[2]).toMatchObject({
		kind: 'changes',
		changes: [{ upsert: { title: 'a' } }],
	})
	expect(JSON.stringify(seen[2])).not.toContain('secret')
})

it('sends the whole window when the plan changed', async () => {
	const seen = await list(await connected())
	await change({ role: 'admin' })
	await vi.waitFor(() => expect(seen).toHaveLength(2))
	expect(seen[1]).toMatchObject({
		kind: 'reset',
		rows: [{ title: 'a' }, { title: 'b' }, { title: 'c' }],
		totalCount: 3,
	})
})

it('sends a live row only when it reads otherwise', async () => {
	const viewer = await connected()
	const draft = await Draft.findFirstOrThrow({ where: { title: 'a' } }, M)
	const seen: LiveMessage[] = []
	await viewer.row('Draft', { where: { id: draft.id } }, (message) =>
		seen.push(message),
	)
	await vi.waitFor(() => expect(seen).toHaveLength(1))
	await change({ seenAt: 1 })
	await builtAt(viewer, 1)
	await change({ role: 'editor' })
	await vi.waitFor(() => expect(seen).toHaveLength(2))
	expect(seen[1]).toMatchObject({
		kind: 'row',
		revision: 2,
		row: { note: 'secret' },
	})
})
