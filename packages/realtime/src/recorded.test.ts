// What a live function followed of what it read (D-154): the keys a `distinct`
// goes through (D-421), the order a `_first` reads in (D-449), its cursor.
import { asUser } from '@ultimabase/testing'
import type { Caller, PluginTypes } from 'ultimabase'
import {
	allow,
	defineApp,
	defineFunction,
	defineModel,
	definePlugin,
	master,
	memory,
} from 'ultimabase'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { LiveMessage, Realtime, RealtimeApi } from './index.ts'
import { realtime, realtimePlugin } from './index.ts'

const M = { as: master }

/** A caller reads the teams that are not hidden. */
const Team = defineModel({
	name: 'Team',
	fields: (f) => ({
		hidden: f.boolean({ default: false }),
		rows: f.many(() => Row, { inverse: 'team' }),
	}),
}).with({ access: { read: ({ where }) => where({ hidden: false }) } })
const Box = defineModel({
	name: 'Box',
	fields: (f) => ({
		label: f.string(),
		rows: f.many(() => Row, { inverse: 'box' }),
		teams: f.count(() => Row, { from: 'rows', distinct: ['team'] }),
	}),
}).with({ access: allow.public })
const Row = defineModel({
	name: 'Row',
	fields: (f) => ({
		amount: f.number(),
		at: f.number({ unique: true }),
		team: f.one(() => Team),
		box: f.one(() => Box),
	}),
}).with({ access: allow.public })

let body: (as: { readonly as: Caller }) => Promise<unknown>
const followed = defineFunction({
	name: 'followed',
	query: true,
	use: [realtime()],
	output: z.unknown(),
	run: async ({ caller }) => body({ as: caller }),
}).with({ access: allow.public, realtime: { debounce: 10 } })

interface Watching extends PluginTypes {
	readonly name: 'watching'
	readonly requires: Realtime
}
let api: RealtimeApi | undefined
const ada = asUser({ id: 'ada' })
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
	identify: async () => ada,
})

let app: ReturnType<typeof defineApp>
beforeEach(async () => {
	app = defineApp({
		database: memory(),
		models: [Team, Box, Row],
		functions: [followed],
		plugins: [realtimePlugin(), watching.plugin()],
	})
	await app.start()
	// The box `a` holds one team twice, `b` two teams.
	const teams = await Team.createManyAndReturn({ data: [{}, {}, {}] }, M)
	const [a, b] = await Box.createManyAndReturn(
		{ data: [{ label: 'a' }, { label: 'b' }] },
		M,
	)
	const rows = [
		[a, 0],
		[a, 0],
		[b, 1],
		[b, 2],
	] as const
	for (const [index, [box, team]] of rows.entries()) {
		const data = {
			amount: index * 10,
			at: index,
			team: { connect: { id: teams[team]?.id ?? '' } },
			box: { connect: { id: box?.id ?? '' } },
		}
		await Row.create({ data }, M)
	}
	// The seeding's writes reach the engine before a test follows.
	await new Promise((done) => setTimeout(done, 60))
})
afterEach(async () => app.stop())

/** The values `run` sends live, before and after `write`. */
async function values(
	run: typeof body,
	write: () => Promise<unknown>,
): Promise<unknown[]> {
	body = run
	const viewer = await api?.connect(new Request('http://localhost/'))
	const seen: LiveMessage[] = []
	await viewer?.value(
		'followed',
		async (caller) => followed.run({ as: caller }),
		(message) => seen.push(message),
	)
	await write()
	await vi.waitFor(() => expect(seen).toHaveLength(2))
	return seen.map((message): unknown => Reflect.get(message, 'value'))
}

const hide = async (): Promise<unknown> =>
	Team.updateMany({ where: {}, data: { hidden: true } }, M)
const move = async (): Promise<unknown> =>
	Row.update({ where: { at: 0 }, data: { at: 9 } }, M)

it.each<[string, typeof body, () => Promise<unknown>, unknown[]]>([
	[
		'a relation in findMany’s distinct',
		async (as) =>
			Row.findMany(
				{ distinct: ['team'], orderBy: { at: 'asc' }, select: { at: true } },
				as,
			),
		hide,
		[[{ at: 0 }, { at: 2 }, { at: 3 }], [{ at: 0 }]],
	],
	[
		'a relation in a selected count’s distinct',
		async (as) =>
			Box.findMany({ select: { teams: true }, orderBy: { label: 'asc' } }, as),
		hide,
		[
			[{ teams: 1 }, { teams: 2 }],
			[{ teams: 1 }, { teams: 1 }],
		],
	],
	[
		'a relation in the distinct of the count it sorts by',
		async (as) =>
			Box.findMany(
				{
					select: { label: true },
					orderBy: [{ teams: 'desc' }, { label: 'asc' }],
				},
				as,
			),
		hide,
		[
			[{ label: 'b' }, { label: 'a' }],
			[{ label: 'a' }, { label: 'b' }],
		],
	],
	[
		'the field an aggregate reads its last in order of',
		async (as) =>
			Row.aggregate(
				{ orderWithin: { at: 'asc' }, _last: { amount: true } },
				as,
			),
		move,
		[{ _last: { amount: 30 } }, { _last: { amount: 0 } }],
	],
	[
		'the field its cursor names',
		async (as) =>
			Row.findMany(
				{
					cursor: { at: 0 },
					orderBy: { amount: 'asc' },
					take: 1,
					select: { amount: true },
				},
				as,
			),
		move,
		[[{ amount: 0 }], []],
	],
])('follows %s', async (_name, run, write, expected) => {
	expect(await values(run, write)).toEqual(expected)
})
