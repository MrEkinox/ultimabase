// `openSession` of `@ultimabase/auth/testing` (D-507): the session a request
// would have, without a sign-in.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuthOptions } from './index.ts'
import { AuthSession } from './sessions.ts'
import {
	bearer,
	callerOf,
	day,
	functionNamed,
	M,
	started,
	trashed,
	User,
} from './test/app.ts'
import { openSession } from './testing.ts'

let stop = async () => undefined as void
afterEach(async () => {
	vi.useRealTimers()
	trashed.clear()
	await stop()
	stop = async () => undefined
})

async function running(options?: AuthOptions) {
	const app = await started(undefined, [], options)
	stop = async () => app.app.stop()
	return app
}

const sessions = async () => AuthSession.findMany({}, M)

describe('openSession', () => {
	it('gives the caller a request with its token has', async () => {
		const { url, ada } = await running()
		const { caller, token } = await openSession({ id: ada.id })
		const [session] = await sessions()
		expect(caller.session).toStrictEqual({ id: session?.id })
		expect(caller.user).toMatchObject({ id: ada.id, email: 'ada@example.com' })
		const read = await callerOf(url, bearer(token))
		expect(read.status).toBe(200)
		expect(JSON.stringify(read.body)).toBe(JSON.stringify(caller))
	})

	it('opens one session at each call, which its own sign-out ends', async () => {
		const { url, ada } = await running()
		const phone = await openSession(ada)
		const laptop = await openSession(ada)
		expect(phone.caller.session.id).not.toBe(laptop.caller.session.id)
		await functionNamed('signOut').run(undefined, { as: phone.caller })
		expect(await sessions()).toMatchObject([{ id: laptop.caller.session.id }])
		expect(await callerOf(url, bearer(phone.token))).toMatchObject({
			status: 401,
		})
		await User.revokeSessions({ id: ada.id }, M)
		expect(await sessions()).toStrictEqual([])
	})

	it("lasts what the application's sessions say", async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		const { ada } = await running({ sessions: { lifetime: 2 * day } })
		await openSession(ada)
		expect(await sessions()).toMatchObject([
			{ expiresAt: new Date(Date.now() + 2 * day) },
		])
	})

	it('does not run onSignIn', async () => {
		const onSignIn = vi.fn<NonNullable<AuthOptions['onSignIn']>>()
		const { ada } = await running({ onSignIn })
		await openSession(ada)
		expect(onSignIn).not.toHaveBeenCalled()
	})

	it('refuses a user unknown or in the trash, and opens nothing', async () => {
		const { ada } = await running()
		trashed.add(ada.id)
		for (const id of [ada.id, 'missing']) {
			await expect(openSession({ id })).rejects.toMatchObject({
				code: 'NOT_FOUND',
				message: 'A connected User does not exist.',
			})
		}
		trashed.clear()
		expect(await sessions()).toStrictEqual([])
	})

	it('runs while the application runs', async () => {
		const { ada } = await running()
		await stop()
		stop = async () => undefined
		await expect(openSession(ada)).rejects.toThrow(
			'openSession runs while an application with authPlugin() runs.',
		)
	})
})
