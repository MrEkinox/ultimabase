// A view read as a value takes a field read rule in `.with({ access })`, as
// a virtual does (D-44): an exists, a count or an aggregate it refuses is
// left out of the row, and typed optional; the model's other fields keep
// their types (#443). A virtual given one is typed optional too, as the
// documentation says of every field a read rule hides.
import { asUser } from '@ultimabase/testing'
import { z } from 'zod'
import { afterEach, beforeEach, expect, expectTypeOf, it } from 'vitest'
import {
	allow,
	defineApp,
	defineModel,
	definePlugin,
	master,
	memory,
} from './index.ts'

const users = definePlugin({ name: 'users', userModel: true })

const Account = defineModel({
	name: 'Account',
	use: [users.use()],
	fields: (f) => ({ name: f.string() }),
}).with({ access: allow.public })

const staff = {
	read: ({ caller }: { caller: { kind: string } }) => caller.kind === 'master',
}

const Team = defineModel({
	name: 'Team',
	fields: (f) => ({
		name: f.string(),
		members: f.many(() => Member, { inverse: 'team' }),
		size: f.count(() => Member, { from: 'members' }),
		hiddenSize: f
			.count(() => Member, { from: 'members' })
			.with({ access: staff }),
		hiddenAny: f
			.exists(() => Member, { from: 'members' })
			.with({ access: staff }),
		hiddenTop: f
			.max(() => Member, { from: 'members', field: 'score' })
			.with({ access: staff }),
		rank: f.virtual(z.number()).with({ access: staff }),
	}),
}).with({ access: allow.public, virtuals: { rank: { run: () => 1 } } })

const Member = defineModel({
	name: 'Member',
	fields: (f) => ({ score: f.number(), team: f.one(() => Team) }),
}).with({ access: allow.public })

const select = {
	name: true,
	size: true,
	hiddenSize: true,
	hiddenAny: true,
	hiddenTop: true,
} as const

let app: ReturnType<typeof defineApp>

beforeEach(async () => {
	app = defineApp({
		database: memory(),
		models: [Account, Team, Member],
		plugins: [users.plugin()],
	})
	await app.start()
	const team = await Team.create({ data: { name: 'Loom' } }, { as: master })
	await Member.create(
		{ data: { score: 3, team: { connect: { id: team.id } } } },
		{ as: master },
	)
})

afterEach(() => app.stop())

it('hides a view its read rule refuses, and types it optional', async () => {
	const [row] = await Team.findMany({ select }, { as: asUser({ id: 'u' }) })
	expect(row).toStrictEqual({ name: 'Loom', size: 1 })
	expectTypeOf(row!.name).toEqualTypeOf<string>()
	expectTypeOf(row!.size).toEqualTypeOf<number>()
	expectTypeOf(row!.hiddenSize).toEqualTypeOf<number | undefined>()
	expectTypeOf(row!.hiddenAny).toEqualTypeOf<boolean | undefined>()
	expectTypeOf(row!.hiddenTop).toEqualTypeOf<number | null | undefined>()
	expect(await Team.findMany({ select }, { as: master })).toStrictEqual([
		{ name: 'Loom', size: 1, hiddenSize: 1, hiddenAny: true, hiddenTop: 3 },
	])
})

it('types optional a virtual its read rule may hide', async () => {
	const user = asUser({ id: 'u' })
	const [row] = await Team.findMany({}, { as: user })
	expect(row && 'rank' in row).toBe(false)
	expectTypeOf(row!.rank).toEqualTypeOf<number | undefined>()
	expectTypeOf(row!.name).toEqualTypeOf<string>()
	const [picked] = await Team.findMany({ select: { rank: true } }, { as: user })
	expect(picked).toStrictEqual({})
	expectTypeOf(picked!.rank).toEqualTypeOf<number | undefined>()
	const [shown] = await Team.findMany({}, { as: master })
	expect(shown?.rank).toBe(1)
})
