// `password({ readEmail })` (D-447): the callers it allows read every
// user's email and passwordSetAt, and filter and sort on them; the user and
// Master still read their own, and nobody else does.
import { authPlugin, defineUser } from '@ultimabase/auth'
import { httpPlugin } from '@ultimabase/http'
import type { Caller, CallerRule } from 'ultimabase'
import { allow, defineApp, memory } from 'ultimabase'
import { afterEach, expect, it } from 'vitest'
import { password, passwordPlugin } from './index.ts'

const staff = new Set<string>()
const isStaff: CallerRule = ({ caller }) =>
	caller.kind === 'user' && staff.has(caller.user.id)

const Member = defineUser({
	name: 'Member',
	use: [password({ readEmail: isStaff })],
	fields: (f) => ({ name: f.string() }),
}).with({ access: { read: allow.public } })

// A rule that reads the row is refused: only the caller decides.
// @ts-expect-error -- `readEmail` is a CallerRule
password({ readEmail: ({ record }: { record: { id: string } }) => !!record })

const as = (user: { readonly id: string }) => {
	const caller: Caller = { kind: 'user', user }
	return { as: caller }
}

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
	await stop?.()
	stop = undefined
	staff.clear()
})

async function members() {
	const app = defineApp({
		database: memory(),
		plugins: [
			httpPlugin({ port: 0 }),
			authPlugin(),
			passwordPlugin({ signUp: ['name'] }),
		],
		models: [Member],
	})
	await app.start()
	stop = async () => app.stop()
	const sign = async (name: string) =>
		Member.signUp({
			email: `${name.toLowerCase()}@example.com`,
			password: 'correct horse',
			data: { name },
		})
	const [ada, bob, eve] = [
		await sign('Ada'),
		await sign('Bob'),
		await sign('Eve'),
	]
	staff.add(eve.id)
	return { ada: as(ada), bob: as(bob), eve: as(eve) }
}

it('lets the callers readEmail allows read, filter and sort the emails', async () => {
	const { eve } = await members()
	const rows = await Member.findMany(
		{
			where: { email: { endsWith: '@example.com' } },
			orderBy: { email: 'desc' },
		},
		eve,
	)
	expect(rows.map(({ email }) => email)).toEqual([
		'eve@example.com',
		'bob@example.com',
		'ada@example.com',
	])
	expect(rows.every(({ passwordSetAt }) => passwordSetAt instanceof Date)).toBe(
		true,
	)
	const found = await Member.count(
		{ where: { passwordSetAt: { lte: new Date() } } },
		eve,
	)
	expect(found).toBe(3)
})

it('keeps each other user to their own email, unfiltered', async () => {
	const { ada } = await members()
	const rows = await Member.findMany({ orderBy: { name: 'asc' } }, ada)
	expect(rows.map(({ email }) => email)).toEqual([
		'ada@example.com',
		undefined,
		undefined,
	])
	await expect(
		Member.findMany({ where: { email: { startsWith: 'b' } } }, ada),
	).rejects.toMatchObject({
		code: 'INVALID_QUERY',
		message:
			'where.email: Member.email has a read rule; only Master filters on it.',
	})
})
