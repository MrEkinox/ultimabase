// `authPlugin()` and `defineUser` (D-112, D-113): a session's token by Bearer
// or cookie, its lifetime, sign-out, revocation, `viewer`, linked accounts,
// the one user model and the warning without a sign-in method.
import { graphqlPlugin } from '@ultimabase/graphql'
import { get } from 'node:http'
import { httpPlugin } from '@ultimabase/http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Adapter, Caller, PluginTypes } from 'ultimabase'
import { defineApp, defineModel, definePlugin, memory } from 'ultimabase'
import { completedCaller, recording } from 'ultimabase/internal'
import { AuthAccount } from './accounts.ts'
import { authPlugin, defineUser } from './index.ts'
import { AuthSession } from './sessions.ts'
import {
	bearer,
	callerOf,
	computed,
	cookie,
	day,
	functionNamed,
	given,
	graphqlOf,
	listening,
	M,
	overSocket,
	signIn,
	socket,
	started,
	trashed,
	User,
} from './test/app.ts'

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
	vi.restoreAllMocks()
	trashed.clear()
	await stop?.()
	stop = undefined
})

/** A database where a session's renewal meets its sign-out. */
function signingOutOnRenewal(): Adapter {
	const database = memory()
	type Write = Parameters<Adapter['write']>[0]
	const signOut: Write = {
		changes: [{ kind: 'delete', model: 'AuthSession', where: {} }],
	}
	// The renewal loads no row: its locked check stands for it (D-341).
	const renews = (write: Write): boolean =>
		write.checks?.some(
			(check) => check.model === 'AuthSession' && check.lock === 'update',
		) ?? false
	return {
		start: async (schema, logger) => database.start(schema, logger),
		stop: async () => database.stop(),
		empty: async () => database.empty(),
		begin: async () => {
			const tx = await database.begin()
			return {
				...tx,
				// Signed out just before the renewal locks its row (D-104).
				write: async (write) => {
					if (renews(write)) await tx.write(signOut)
					return tx.write(write)
				},
			}
		},
		find: async (read) => database.find(read),
		count: async (read) => database.count(read),
		aggregate: async (read) => database.aggregate(read),
		write: async (write) => {
			if (renews(write)) await database.write(signOut)
			return database.write(write)
		},
	}
}

async function server() {
	const running = await started()
	stop = async () => running.app.stop()
	return running
}

describe('a session', () => {
	it('sets an HttpOnly cookie, and identifies by Bearer or cookie', async () => {
		const { url, ada } = await server()
		const signed = await signIn(url, ada.id)
		expect(signed.setCookie).toBe(
			`ultimabase_session=${signed.token}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`,
		)
		const user = { kind: 'user', user: { id: ada.id, email: ada.email } }
		const byBearer = await callerOf(url, bearer(signed.token))
		expect(byBearer).toMatchObject({ status: 200, body: user })
		const byCookie = await callerOf(url, cookie(signed.token))
		expect(byCookie).toMatchObject({ status: 200, body: user })
	})

	it('finds its cookie among the others a browser sends', async () => {
		const { url, ada } = await server()
		const { token } = await signIn(url, ada.id)
		const cookies = `theme=dark; ultimabase_session=${token}; other=1`
		const read = await callerOf(url, { cookie: cookies })
		expect(read).toMatchObject({ status: 200, body: { user: { id: ada.id } } })
	})

	it('reads the Bearer before the cookie', async () => {
		const { url, ada } = await server()
		const grace = await User.create({ data: { email: 'grace@example.com' } }, M)
		const first = await signIn(url, ada.id)
		const second = await signIn(url, grace.id)
		const both = await callerOf(url, {
			...bearer(first.token),
			...cookie(second.token),
		})
		expect(both.body).toMatchObject({ user: { id: ada.id } })
	})

	it('leaves another Authorization scheme to other plugins', async () => {
		const { url, ada } = await server()
		const { token } = await signIn(url, ada.id)
		const basic = { authorization: 'Basic YWRhOnNlY3JldA==' }
		expect((await callerOf(url, basic)).body).toStrictEqual({
			kind: 'anonymous',
		})
		const withCookie = await callerOf(url, { ...basic, ...cookie(token) })
		expect(withCookie.body).toMatchObject({ user: { id: ada.id } })
	})

	it('refuses an unknown or empty Bearer with 401', async () => {
		const { url } = await server()
		for (const authorization of ['Bearer nope', 'Bearer', 'bearer   ']) {
			const refused = await callerOf(url, { authorization })
			expect(refused).toMatchObject({
				status: 401,
				body: {
					code: 'UNAUTHENTICATED',
					message: 'The session expired or was revoked: sign in again.',
				},
			})
		}
	})

	it('refuses the Bearer of a session whose user is gone', async () => {
		const { url } = await server()
		const { token } = await signIn(url, 'ghost')
		expect((await callerOf(url, bearer(token))).status).toBe(401)
	})

	it('leaves a stale cookie anonymous, so the browser can sign in again', async () => {
		const { url } = await server()
		const stale = await callerOf(url, cookie('nope'))
		expect(stale).toStrictEqual({ status: 200, body: { kind: 'anonymous' } })
		const other = await callerOf(url, { cookie: 'theme=dark' })
		expect(other.body).toStrictEqual({ kind: 'anonymous' })
	})

	it('stores the token’s digest only', async () => {
		const { url, ada } = await server()
		const { token } = await signIn(url, ada.id)
		const [session] = await AuthSession.findMany(
			{ include: { user: { select: { id: true } } } },
			M,
		)
		expect(session?.user?.id).toBe(ada.id)
		expect(session?.tokenHash).not.toBe(token)
		expect(session?.tokenHash).toMatch(/^[\w-]{43}$/)
	})
})

const identifiedBy = async (url: string, headers: Record<string, string>) =>
	given.identify?.(new Request(url, { headers }))

const live = async (ids: readonly string[]) => given.auth?.liveSessions(ids)

describe('the caller’s session (D-407)', () => {
	it('is the session of the token the caller was read from', async () => {
		const { url, ada } = await server()
		const first = await signIn(url, ada.id)
		const second = await signIn(url, ada.id)
		const sessions = await AuthSession.findMany(
			{ orderBy: { createdAt: 'asc' } },
			M,
		)
		const ids = sessions.map(({ id }) => ({ id }))
		const byBearer = await identifiedBy(url, bearer(first.token))
		const byCookie = await identifiedBy(url, cookie(second.token))
		expect(byBearer).toMatchObject({ kind: 'user', session: ids[0] })
		expect(byCookie).toMatchObject({ kind: 'user', session: ids[1] })
	})

	it('keeps the callers it completed when a session opens or renews', async () => {
		let completions = 0
		interface Badge extends PluginTypes {
			readonly name: 'badge'
		}
		const badge = definePlugin<Badge>({
			name: 'badge',
			manifest: { name: 'badge', version: '1.0.0' },
			caller: () => {
				completions += 1
				return { badge: 'gold' }
			},
		})
		const running = await started(memory(), [badge.plugin()])
		stop = async () => running.app.stop()
		const { url, ada } = running
		const { token } = await signIn(url, ada.id)
		const bob = await User.create({ data: { email: 'bob@example.com' } }, M)
		const first = await callerOf(url, bearer(token))
		await signIn(url, bob.id)
		// Bob's session renews: its expiry moves.
		const where = { user: { is: { id: bob.id } } }
		const expiresAt = new Date(Date.now() + day)
		await AuthSession.updateMany({ where, data: { expiresAt } }, M)
		await new Promise((resolve) => setImmediate(resolve))
		expect(await callerOf(url, bearer(token))).toStrictEqual(first)
		expect(completions).toBe(1)
	})

	it('is undefined for a user caller no token built', async () => {
		const { ada } = await server()
		const caller = await completedCaller({ kind: 'user', user: ada })
		expect(caller.kind).toBe('user')
		expect(Reflect.get(caller, 'session')).toBeUndefined()
	})

	it('is live until it is revoked or expires', async () => {
		const { url, ada } = await server()
		const bob = await User.create({ data: { email: 'bob@example.com' } }, M)
		await signIn(url, ada.id)
		await signIn(url, bob.id)
		const sessions = await AuthSession.findMany(
			{ include: { user: { select: { id: true } } } },
			M,
		)
		const ids = sessions.map(({ id }) => id)
		const adas = sessions.filter(({ user }) => user?.id === ada.id)
		// An empty list reads nothing.
		const empty = await recording(async () => live([]))
		expect(empty).toStrictEqual({ result: new Set(), reads: [] })
		expect(await live([...ids, 'unknown'])).toStrictEqual(new Set(ids))
		await fetch(`${url}/revoke`, {
			method: 'POST',
			body: JSON.stringify({ id: bob.id }),
		})
		expect(await live(ids)).toStrictEqual(new Set(adas.map(({ id }) => id)))
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30 * day + 1)
		expect(await live(ids)).toStrictEqual(new Set())
	})

	it('is not live while its user is in the trash', async () => {
		const { url, ada } = await server()
		const { token } = await signIn(url, ada.id)
		const ids = (await AuthSession.findMany({}, M)).map(({ id }) => id)
		expect(await live(ids)).toStrictEqual(new Set(ids))
		trashed.add(ada.id)
		expect(await live(ids)).toStrictEqual(new Set())
		expect((await callerOf(url, bearer(token))).status).toBe(401)
		// Restored, the user has its session back (D-333).
		trashed.clear()
		expect(await live(ids)).toStrictEqual(new Set(ids))
	})
})

describe('a session’s lifetime', () => {
	it('ends 30 days after its last use, and is deleted', async () => {
		const { url, ada } = await server()
		const { token } = await signIn(url, ada.id)
		const now = Date.now()
		vi.spyOn(Date, 'now').mockReturnValue(now + 30 * day + 1)
		expect((await callerOf(url, bearer(token))).status).toBe(401)
		expect(await AuthSession.count({}, M)).toBe(0)
	})

	it('is renewed when used with less than 15 days left', async () => {
		const { url, ada } = await server()
		const { token } = await signIn(url, ada.id)
		const now = Date.now()
		vi.spyOn(Date, 'now').mockReturnValue(now + 20 * day)
		expect((await callerOf(url, bearer(token))).status).toBe(200)
		const [renewed] = await AuthSession.findMany({}, M)
		expect(renewed?.expiresAt.getTime()).toBe(now + 50 * day)
	})

	it('ends one year after its sign-in, however often it is used', async () => {
		const { url, ada } = await server()
		const { token } = await signIn(url, ada.id)
		const [opened] = await AuthSession.findMany({}, M)
		const now = opened?.createdAt.getTime() ?? 0
		for (let used = 20; used < 365; used += 20) {
			vi.spyOn(Date, 'now').mockReturnValue(now + used * day)
			expect((await callerOf(url, bearer(token))).status).toBe(200)
		}
		const [renewed] = await AuthSession.findMany({}, M)
		expect(renewed?.expiresAt.getTime()).toBe(now + 365 * day)
		// Renewed to its end on day 340, it is not written again on day 360.
		expect(renewed?.updatedAt.getTime()).toBe(now + 340 * day)
		vi.spyOn(Date, 'now').mockReturnValue(now + 365 * day + 1)
		expect((await callerOf(url, bearer(token))).status).toBe(401)
	})

	it('ends when signed out while it is renewed', async () => {
		const running = await started(signingOutOnRenewal())
		stop = async () => running.app.stop()
		const { token } = await signIn(running.url, running.ada.id)
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 20 * day)
		const renewed = await callerOf(running.url, bearer(token))
		expect(renewed.status).toBe(401)
	})

	it('tells when the caller it builds stops holding', async () => {
		const { url, ada } = await server()
		const { token } = await signIn(url, ada.id)
		const identified = async () =>
			recording(async () =>
				given.identify?.(new Request(url, { headers: bearer(token) })),
			)
		const [opened] = await AuthSession.findMany({}, M)
		expect((await identified()).expires).toStrictEqual(opened?.expiresAt)
		const now = Date.now()
		vi.spyOn(Date, 'now').mockReturnValue(now + 20 * day)
		expect((await identified()).expires).toStrictEqual(new Date(now + 50 * day))
	})

	// A kept caller reads nothing: a live viewer built on it would not end
	// with its session or its user (D-343).
	it('reads its session and its user for a recording, though kept', async () => {
		const { url, ada } = await server()
		const { token } = await signIn(url, ada.id)
		expect((await callerOf(url, bearer(token))).status).toBe(200)
		const { reads } = await recording(async () =>
			given.identify?.(new Request(url, { headers: bearer(token) })),
		)
		const [session] = await AuthSession.findMany({}, M)
		expect(reads.map(({ model, ids }) => ({ model, ids }))).toEqual(
			expect.arrayContaining([
				{ model: 'AuthSession', ids: [session?.id] },
				{ model: 'User', ids: [ada.id] },
			]),
		)
	})

	// A default virtual of the user model, read as Master, would run on each
	// caller and join its recording: its models' writes would rebuild every
	// signed-in caller (#442).
	it('reads its user’s stored fields, no default virtual', async () => {
		const { url, ada } = await server()
		const { token } = await signIn(url, ada.id)
		const before = computed.visits
		const { body } = await callerOf(url, bearer(token))
		expect(body).toMatchObject({ user: { id: ada.id } })
		expect(body).not.toHaveProperty('user.visits')
		expect(computed.visits).toBe(before)
	})

	it('keeps its end when used with more than 15 days left', async () => {
		const { url, ada } = await server()
		const { token } = await signIn(url, ada.id)
		const [opened] = await AuthSession.findMany({}, M)
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + day)
		expect((await callerOf(url, bearer(token))).status).toBe(200)
		const [used] = await AuthSession.findMany({}, M)
		expect(used?.expiresAt).toStrictEqual(opened?.expiresAt)
	})

	it('signing in again ends the cookie’s session, not a Bearer’s', async () => {
		const { url, ada } = await server()
		const kept = await signIn(url, ada.id)
		const replaced = await signIn(url, ada.id)
		const again = await signIn(url, ada.id, cookie(replaced.token))
		await signIn(url, ada.id, bearer(kept.token))
		expect((await callerOf(url, bearer(replaced.token))).status).toBe(401)
		expect((await callerOf(url, bearer(kept.token))).status).toBe(200)
		expect((await callerOf(url, bearer(again.token))).status).toBe(200)
	})

	it('over a WebSocket, fails and leaves the sessions as they were', async () => {
		const { url, ada } = await server()
		const { token } = await signIn(url, ada.id)
		const [held] = await AuthSession.findMany({}, M)
		const signing = given.auth?.signIn(ada.id, socket(token))
		await expect(signing).rejects.toMatchObject(overSocket)
		expect(await AuthSession.findMany({}, M)).toStrictEqual([held])
		expect((await callerOf(url, bearer(token))).status).toBe(200)
	})

	it('signing in ends every expired session, whoever’s it was', async () => {
		const { url, ada } = await server()
		const bob = await User.create({ data: { email: 'bob@example.com' } }, M)
		await signIn(url, ada.id)
		await signIn(url, bob.id)
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * day)
		await signIn(url, ada.id)
		expect(await AuthSession.count({}, M)).toBe(1)
	})
})

describe('sessions an application sets', () => {
	const hour = 60 * 60 * 1000
	const sessions = { lifetime: 8 * hour, longest: day }
	async function shorter() {
		const running = await started(memory(), [], { sessions })
		stop = async () => running.app.stop()
		return running
	}

	it('end a lifetime after their last use, renewed with half of it left', async () => {
		const { url, ada } = await shorter()
		const { token } = await signIn(url, ada.id)
		const [opened] = await AuthSession.findMany({}, M)
		const now = (opened?.expiresAt.getTime() ?? 0) - 8 * hour
		vi.spyOn(Date, 'now').mockReturnValue(now + 3 * hour)
		expect((await callerOf(url, bearer(token))).status).toBe(200)
		const [kept] = await AuthSession.findMany({}, M)
		expect(kept?.expiresAt.getTime()).toBe(now + 8 * hour)
		vi.spyOn(Date, 'now').mockReturnValue(now + 5 * hour)
		expect((await callerOf(url, bearer(token))).status).toBe(200)
		const [renewed] = await AuthSession.findMany({}, M)
		expect(renewed?.expiresAt.getTime()).toBe(now + 13 * hour)
		vi.spyOn(Date, 'now').mockReturnValue(now + 13 * hour + 1)
		expect((await callerOf(url, bearer(token))).status).toBe(401)
	})

	it('end at the longest after the sign-in, and so does the cookie', async () => {
		const { url, ada } = await shorter()
		const signed = await signIn(url, ada.id)
		expect(signed.setCookie).toBe(
			`ultimabase_session=${signed.token}; Max-Age=86400; Path=/; HttpOnly; SameSite=Lax`,
		)
		const [opened] = await AuthSession.findMany({}, M)
		const now = opened?.createdAt.getTime() ?? 0
		for (let used = 5; used <= 20; used += 5) {
			vi.spyOn(Date, 'now').mockReturnValue(now + used * hour)
			expect((await callerOf(url, bearer(signed.token))).status).toBe(200)
		}
		const [renewed] = await AuthSession.findMany({}, M)
		expect(renewed?.expiresAt.getTime()).toBe(now + day)
		vi.spyOn(Date, 'now').mockReturnValue(now + day + 1)
		expect((await callerOf(url, bearer(signed.token))).status).toBe(401)
	})

	it('keep the browser’s longest cookie past it', async () => {
		const running = await started(memory(), [], {
			sessions: { longest: 1000 * day },
		})
		stop = async () => running.app.stop()
		const signed = await signIn(running.url, running.ada.id)
		expect(signed.setCookie).toContain('; Max-Age=34560000;')
	})

	it.each([
		[{ lifetime: 0 }],
		[{ longest: -day }],
		[{ lifetime: Number.NaN }],
		[{ longest: Number.POSITIVE_INFINITY }],
	])('refuse to start with %o', async (refused) => {
		const app = defineApp({
			database: memory(),
			plugins: [
				httpPlugin({ port: 0 }),
				graphqlPlugin(),
				authPlugin({ sessions: refused }),
			],
			models: [User],
			logger: listening([]),
		})
		await expect(app.start()).rejects.toThrow(
			'authPlugin() sessions: lifetime and longest are positive numbers of milliseconds.',
		)
	})

	it('refuse to start with a lifetime longer than the longest', async () => {
		const app = defineApp({
			database: memory(),
			plugins: [
				httpPlugin({ port: 0 }),
				graphqlPlugin(),
				authPlugin({ sessions: { lifetime: 400 * day } }),
			],
			models: [User],
			logger: listening([]),
		})
		await expect(app.start()).rejects.toThrow(
			'authPlugin() sessions: lifetime is longer than longest.',
		)
	})
})

const signOut = async (url: string, headers: Record<string, string>) =>
	graphqlOf(url, 'mutation { signOut }', headers)
const cleared = 'ultimabase_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax'

describe('signing out', () => {
	it('ends the Bearer’s or the cookie’s session and clears the cookie', async () => {
		const { url, ada } = await server()
		for (const carry of [bearer, cookie]) {
			const { token } = await signIn(url, ada.id)
			const signedOut = await signOut(url, carry(token))
			expect(signedOut).toStrictEqual({
				status: 200,
				body: { data: { signOut: true } },
				setCookie: [cleared],
			})
			expect((await callerOf(url, bearer(token))).status).toBe(401)
		}
		expect(await AuthSession.count({}, M)).toBe(0)
	})

	it('ends the session of a caller its plugins completed', async () => {
		interface Badge extends PluginTypes {
			readonly name: 'badge'
		}
		const badge = definePlugin<Badge>({
			name: 'badge',
			manifest: { name: 'badge', version: '1.0.0' },
			caller: () => ({ badge: 'gold' }),
		})
		const running = await started(memory(), [badge.plugin()])
		stop = async () => running.app.stop()
		const { url, ada } = running
		const { token } = await signIn(url, ada.id)
		const completed = await callerOf(url, bearer(token))
		expect(completed.body).toMatchObject({ badge: 'gold' })
		await signOut(url, bearer(token))
		expect((await callerOf(url, bearer(token))).status).toBe(401)
	})

	it('ends the cookie’s session too when a Bearer signs out', async () => {
		const { url, ada } = await server()
		const first = await signIn(url, ada.id)
		const second = await signIn(url, ada.id)
		const headers = { ...bearer(first.token), ...cookie(second.token) }
		const signedOut = await signOut(url, headers)
		expect(signedOut.setCookie).toStrictEqual([cleared])
		expect(await AuthSession.count({}, M)).toBe(0)
	})

	it('ends only the request’s session', async () => {
		const { url, ada } = await server()
		const first = await signIn(url, ada.id)
		const second = await signIn(url, ada.id)
		await signOut(url, bearer(first.token))
		expect((await callerOf(url, bearer(second.token))).status).toBe(200)
	})

	it('clears the cookie without a session, or with a stale one', async () => {
		const { url } = await server()
		for (const headers of [{}, cookie('nope')]) {
			const signedOut = await signOut(url, headers)
			expect(signedOut.body).toStrictEqual({ data: { signOut: true } })
			expect(signedOut.setCookie).toStrictEqual([cleared])
		}
	})

	it('is no route', async () => {
		const { url } = await server()
		const response = await fetch(`${url}/auth/sign-out`, { method: 'POST' })
		expect(response.status).toBe(404)
	})

	it('over a WebSocket, fails before it ends a session', async () => {
		const { url, ada } = await server()
		const { token } = await signIn(url, ada.id)
		const ending = functionNamed('signOut').run(undefined, M, socket(token))
		await expect(ending).rejects.toMatchObject(overSocket)
		expect((await callerOf(url, bearer(token))).status).toBe(200)
	})

	it('from server code, ends no session and sets no cookie', async () => {
		const { url, ada } = await server()
		const { token } = await signIn(url, ada.id)
		await expect(functionNamed('signOut').run(undefined, M)).resolves.toBe(
			undefined,
		)
		expect((await callerOf(url, bearer(token))).status).toBe(200)
	})
})

describe('viewer', () => {
	it('is the caller’s user, read as the caller', async () => {
		const { url, ada } = await server()
		await User.update({ where: { id: ada.id }, data: { note: 'private' } }, M)
		const { token } = await signIn(url, ada.id)
		const read = await graphqlOf(url, '{ viewer { id email } }', bearer(token))
		expect(read.body).toStrictEqual({
			data: { viewer: { id: ada.id, email: ada.email } },
		})
		const caller: Caller = { kind: 'user', user: ada }
		const viewed = await functionNamed('viewer').run(undefined, { as: caller })
		expect(viewed).toMatchObject({ id: ada.id, email: ada.email })
		expect(viewed).not.toHaveProperty('note')
	})

	it('is null when anonymous, as Master, or when the rule refuses the row', async () => {
		const { url } = await server()
		const read = await graphqlOf(url, '{ viewer { id } }')
		expect(read.body).toStrictEqual({ data: { viewer: null } })
		const viewer = functionNamed('viewer')
		await expect(viewer.run(undefined, M)).resolves.toBeNull()
		const ghost: Caller = { kind: 'user', user: { id: 'ghost' } }
		await expect(viewer.run(undefined, { as: ghost })).resolves.toBeNull()
	})
})

describe('revoking', () => {
	it('ends every session of the user', async () => {
		const { url, ada } = await server()
		const first = await signIn(url, ada.id)
		const second = await signIn(url, ada.id)
		await fetch(`${url}/revoke`, {
			method: 'POST',
			body: JSON.stringify({ id: ada.id }),
		})
		expect((await callerOf(url, bearer(first.token))).status).toBe(401)
		expect((await callerOf(url, bearer(second.token))).status).toBe(401)
	})

	it('happens when the user is deleted', async () => {
		const { url, ada } = await server()
		await signIn(url, ada.id)
		await User.delete({ where: { id: ada.id } }, M)
		expect(await AuthSession.count({}, M)).toBe(0)
	})

	it('is the command User.revokeSessions, as Master or as the user', async () => {
		const { url, ada } = await server()
		const grace = await User.create({ data: { email: 'grace@example.com' } }, M)
		const asAda: Caller = { kind: 'user', user: ada }
		const forged = { kind: 'master', master: { source: 'code' } } as const
		const refusals = [
			undefined,
			{},
			{ as: { kind: 'anonymous' } as const },
			{ as: { kind: 'user', user: grace } as const },
			{ as: forged },
		]
		const { token } = await signIn(url, ada.id)
		for (const options of refusals) {
			await expect(
				User.revokeSessions({ id: ada.id }, options),
			).rejects.toMatchObject({
				code: 'ACCESS_DENIED',
				message: 'User.revokeSessions runs as Master or as the user.',
			})
		}
		expect((await callerOf(url, bearer(token))).status).toBe(200)
		for (const options of [M, { as: asAda }]) {
			const signed = await signIn(url, ada.id)
			await User.revokeSessions({ id: ada.id }, options)
			expect((await callerOf(url, bearer(signed.token))).status).toBe(401)
		}
	})

	it('refuses a user in the trash or unknown, whose sessions it cannot end (D-498)', async () => {
		const { url, ada } = await server()
		// Signed out already, there is nothing to end.
		await User.revokeSessions({ id: ada.id }, M)
		const { token } = await signIn(url, ada.id)
		trashed.add(ada.id)
		for (const id of [ada.id, 'nobody']) {
			await expect(User.revokeSessions({ id }, M)).rejects.toMatchObject({
				code: 'NOT_FOUND',
				message: `User ${id} does not exist.`,
			})
		}
		// Once restored, the session the refusal told of is still open.
		trashed.clear()
		expect((await callerOf(url, bearer(token))).status).toBe(200)
		await User.revokeSessions({ id: ada.id }, M)
		expect((await callerOf(url, bearer(token))).status).toBe(401)
	})
})

describe('linked accounts', () => {
	it('find the user a method’s subject signs in as', async () => {
		const { ada } = await server()
		const auth = given.auth
		await auth?.linkAccount(ada.id, 'password', 'ada@example.com')
		await expect(
			auth?.accountOf('password', 'ada@example.com'),
		).resolves.toStrictEqual({ userId: ada.id })
		await expect(
			auth?.accountOf('google', 'ada@example.com'),
		).resolves.toBeUndefined()
	})

	it('give the subject a user is known by to a method', async () => {
		const { ada } = await server()
		const grace = await User.create({ data: { email: 'grace@example.com' } }, M)
		const auth = given.auth
		await auth?.linkAccount(grace.id, 'password', 'grace@example.com')
		await auth?.linkAccount(ada.id, 'google', '1234')
		await auth?.linkAccount(ada.id, 'password', 'ada@example.com')
		await expect(auth?.subjectOf(ada.id, 'password')).resolves.toBe(
			'ada@example.com',
		)
		await expect(auth?.subjectOf(ada.id, 'github')).resolves.toBeUndefined()
	})

	it('unlink one method’s account, and none linked is no error', async () => {
		const { ada } = await server()
		const auth = given.auth
		await auth?.linkAccount(ada.id, 'google', '1234')
		await auth?.linkAccount(ada.id, 'password', 'ada@example.com')
		await auth?.unlinkAccount(ada.id, 'password')
		await auth?.unlinkAccount(ada.id, 'github')
		await expect(auth?.subjectOf(ada.id, 'password')).resolves.toBeUndefined()
		await expect(auth?.subjectOf(ada.id, 'google')).resolves.toBe('1234')
	})

	it('take a method’s subject once', async () => {
		const { ada } = await server()
		const grace = await User.create({ data: { email: 'grace@example.com' } }, M)
		await given.auth?.linkAccount(ada.id, 'password', 'ada@example.com')
		await given.auth?.linkAccount(ada.id, 'google', '1234')
		await expect(
			given.auth?.linkAccount(grace.id, 'password', 'ada@example.com'),
		).rejects.toMatchObject({ code: 'UNIQUE_VIOLATION' })
	})

	it('go with the user', async () => {
		const { ada } = await server()
		const grace = await User.create({ data: { email: 'grace@example.com' } }, M)
		await given.auth?.linkAccount(ada.id, 'password', 'ada@example.com')
		await given.auth?.linkAccount(grace.id, 'password', 'grace@example.com')
		await User.delete({ where: { id: ada.id } }, M)
		const left = await AuthAccount.findMany(
			{ include: { user: { select: { id: true } } } },
			M,
		)
		expect(left.map(({ user }) => user?.id)).toStrictEqual([grace.id])
	})
})

describe('the user model', () => {
	const Member = defineUser({
		name: 'Member',
		dbName: 'members',
		fields: (f) => ({ name: f.string() }),
	})

	it('is required', async () => {
		const app = defineApp({
			database: memory(),
			plugins: [httpPlugin({ port: 0 }), authPlugin()],
			models: [],
			logger: listening([]),
		})
		await expect(app.start()).rejects.toThrow(
			"AuthSession.user: the auth plugin needs the application's user model, and none is declared.",
		)
	})

	it('is declared with defineUser', async () => {
		const users = definePlugin({ name: 'users', userModel: true })
		const Account = defineModel({
			name: 'Account',
			use: [users.use()],
			fields: (f) => ({ name: f.string() }),
		})
		const app = defineApp({
			database: memory(),
			plugins: [httpPlugin({ port: 0 }), users.plugin(), authPlugin()],
			models: [Account],
			logger: listening([]),
		})
		await expect(app.start()).rejects.toThrow(
			'authPlugin() needs a user model: declare it with defineUser.',
		)
	})

	it('is one', async () => {
		const app = defineApp({
			database: memory(),
			plugins: [httpPlugin({ port: 0 }), graphqlPlugin(), authPlugin()],
			models: [User, Member],
			logger: listening([]),
		})
		await expect(app.start()).rejects.toThrow(
			'User and Member each use a plugin of the user model; one model does.',
		)
	})
})

describe('without a sign-in method', () => {
	it('warns at start that nobody signs in', async () => {
		const warnings: string[] = []
		const app = defineApp({
			database: memory(),
			plugins: [httpPlugin({ port: 0 }), graphqlPlugin(), authPlugin()],
			models: [User],
			logger: listening([], warnings),
		})
		await app.start()
		await app.stop()
		expect(warnings).toStrictEqual([
			'authPlugin() has no sign-in method: add one, as passwordPlugin().',
		])
	})
})

/** A request to `url` for `host`, which `fetch` cannot send. */
const sentTo = async (url: string, host: string) =>
	new Promise((resolve, reject) => {
		get(`${url}/caller`, { headers: { host } }, (response) => {
			response.resume().on('end', resolve)
		}).on('error', reject)
	})

describe('the cookie', () => {
	const environment = process.env['NODE_ENV']
	afterEach(() => {
		process.env['NODE_ENV'] = environment
	})

	it('warns once when sent to a host that is not local without Secure', async () => {
		const { url, warnings } = await server()
		for (const host of ['localhost', 'app.localhost', '127.0.0.1', '[::1]']) {
			await sentTo(url, host)
		}
		expect(warnings).toStrictEqual([])
		await sentTo(url, 'example.com')
		await sentTo(url, 'example.com')
		expect(warnings).toStrictEqual([
			'auth serves example.com a session cookie without Secure: set NODE_ENV=production.',
		])
	})

	it('carries no mutation a page of another site can send (D-115)', async () => {
		const { url, ada } = await server()
		const { token } = await signIn(url, ada.id)
		const query = 'mutation { signOut }'
		// A link or an image sends a GET; a form, a POST that is not JSON.
		const linked = await fetch(
			`${url}/graphql?query=${encodeURIComponent(query)}`,
			{ headers: { accept: 'application/json', ...cookie(token) } },
		)
		expect(linked.status).toBe(405)
		for (const type of ['text/plain', 'application/x-www-form-urlencoded']) {
			const posted = await fetch(`${url}/graphql`, {
				method: 'POST',
				headers: { 'content-type': type, ...cookie(token) },
				body: JSON.stringify({ query }),
			})
			// http refuses a form with cookies from no allowed origin (D-106).
			expect(posted.status).toBe(403)
			const ownPage = await fetch(`${url}/graphql`, {
				method: 'POST',
				headers: {
					'content-type': type,
					'sec-fetch-site': 'same-origin',
					...cookie(token),
				},
				body: JSON.stringify({ query }),
			})
			expect(ownPage.status).toBe(415)
		}
		expect((await callerOf(url, cookie(token))).status).toBe(200)
		expect(await AuthSession.count({}, M)).toBe(1)
	})

	it('is Secure and __Host- in production, set and cleared so', async () => {
		process.env['NODE_ENV'] = 'production'
		const { url, ada } = await server()
		const signed = await signIn(url, ada.id)
		expect(signed.setCookie).toBe(
			`__Host-ultimabase_session=${signed.token}; Max-Age=31536000; Path=/; HttpOnly; Secure; SameSite=Lax`,
		)
		const session = { cookie: `__Host-ultimabase_session=${signed.token}` }
		const signedOut = await signOut(url, session)
		expect(signedOut.setCookie).toStrictEqual([
			'__Host-ultimabase_session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax',
		])
		expect((await callerOf(url, bearer(signed.token))).status).toBe(401)
	})
})
