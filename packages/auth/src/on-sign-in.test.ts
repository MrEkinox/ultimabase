// auth's `onSignIn` (D-410): what it receives, and a refusal that opens no
// session, keeps the one its cookie holds and rolls back what the function
// wrote. The cookie a refusal must not set is proven over GraphQL, in
// password: HTTP drops a route's cookies when it throws.
import { afterEach, describe, expect, it } from 'vitest'
import { memory, PublicError } from 'ultimabase'
import type { SignIn } from './index.ts'
import { AuthSession } from './sessions.ts'
import {
	bearer,
	callerOf,
	computed,
	cookie,
	given,
	M,
	signIn,
	started,
	User,
} from './test/app.ts'

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
	await stop?.()
	stop = undefined
})

async function server(onSignIn: (signIn: SignIn) => Promise<void>) {
	const running = await started(memory(), [], { onSignIn })
	stop = async () => running.app.stop()
	return running
}

describe('onSignIn', () => {
	it('receives the user’s row, the client and the method', async () => {
		const seen: SignIn[] = []
		const { url, ada } = await server(async (signing) => {
			seen.push(signing)
		})
		await User.update({ where: { id: ada.id }, data: { note: 'kept' } }, M)
		const before = computed.visits
		await given.auth?.signIn(ada.id, undefined, 'stand-in')
		await signIn(url, ada.id)
		const loopback: unknown = expect.stringMatching(
			/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/,
		)
		const row = { id: ada.id, email: 'ada@example.com', note: 'kept' }
		expect(seen).toMatchObject([
			{ user: row, client: undefined, method: 'stand-in' },
			{ user: row, client: { address: loopback }, method: undefined },
		])
		// Its row holds the stored fields, as its type says (#442).
		expect(seen[0]?.user).not.toHaveProperty('visits')
		expect(computed.visits).toBe(before)
	})

	it('refuses with its error, and leaves the sessions and rows as they were', async () => {
		let banned = false
		const { url, ada } = await server(async () => {
			await User.create({ data: { email: 'bob@example.com' } }, M)
			if (!banned) return
			throw new PublicError('ACCOUNT_SUSPENDED', 'This account is suspended.', {
				details: { until: '2026-12-01T00:00:00.000Z' },
			})
		})
		const { token } = await signIn(url, ada.id)
		await User.deleteMany({ where: { email: 'bob@example.com' } }, M)
		const [held] = await AuthSession.findMany({}, M)
		banned = true
		const response = await fetch(`${url}/sign-in`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...cookie(token) },
			body: JSON.stringify({ id: ada.id }),
		})
		expect(await response.json()).toMatchObject({
			code: 'ACCOUNT_SUSPENDED',
			message: 'This account is suspended.',
			details: { until: '2026-12-01T00:00:00.000Z' },
		})
		expect(await AuthSession.findMany({}, M)).toStrictEqual([held])
		expect((await callerOf(url, bearer(token))).status).toBe(200)
		expect(await User.count({ where: { email: 'bob@example.com' } }, M)).toBe(0)
	})

	it('is not run for a user who does not exist', async () => {
		const seen: SignIn[] = []
		await server(async (signing) => {
			seen.push(signing)
		})
		await expect(given.auth?.signIn('missing')).rejects.toMatchObject({
			code: 'NOT_FOUND',
			message: 'User missing does not exist.',
		})
		expect(seen).toStrictEqual([])
		expect(await AuthSession.count({}, M)).toBe(0)
	})
})
