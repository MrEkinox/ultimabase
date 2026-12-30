// `fcm.register` and `fcm.unregister` (D-474 point 4): one device per
// session, and a FID follows the session that last registered it.
import { openSession } from '@ultimabase/auth/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { fcm } from './fcm.ts'
import { M, saved, started, User } from './test/app.ts'

let stop = async () => undefined as void
afterEach(async () => {
	await stop()
	stop = async () => undefined
})

async function running(serviceAccount?: 'none') {
	const app = await started(serviceAccount)
	stop = app.stop
	return app
}

describe('fcm.register', () => {
	it('saves the device of the caller’s session, again and again', async () => {
		const { ada, fake } = await running()
		const { caller } = await openSession(ada)
		const fid = fake.device()
		const device = { sessionId: caller.session.id, fid, user: ada.id }
		expect(await fcm.register(caller, fid)).toBe(true)
		expect(await saved()).toStrictEqual([device])
		// The SDK gives the same FID again, at any time.
		expect(await fcm.register(caller, fid)).toBe(true)
		expect(await saved()).toStrictEqual([device])
	})

	it('replaces the device the session had', async () => {
		const { ada, fake } = await running()
		const { caller } = await openSession(ada)
		await fcm.register(caller, fake.device())
		const fid = fake.device()
		await fcm.register(caller, fid)
		expect(await saved()).toMatchObject([{ fid }])
	})

	it('moves a device to the account that signs in on it', async () => {
		const { ada, fake, device } = await running()
		const bob = await User.create({ data: { email: 'bob@example.com' } }, M)
		const fid = await device(ada)
		const other = await device(ada)
		const { caller } = await openSession(bob)
		await fcm.register(caller, fid)
		const devices = await saved()
		expect(devices).toHaveLength(2)
		expect(devices).toContainEqual({
			sessionId: caller.session.id,
			fid,
			user: bob.id,
		})
		expect(devices.find((each) => each.fid === other)?.user).toBe(ada.id)
		expect(fake.messages).toStrictEqual([])
	})

	it('refuses what is no FID, by its length only', async () => {
		const { ada } = await running()
		const { caller } = await openSession(ada)
		const message = 'is a Firebase installation ID, 1 to 512 characters'
		for (const wrong of ['', 'a'.repeat(513), 7, undefined]) {
			const fid: unknown = wrong
			// @ts-expect-error -- a client sends what it wants.
			await expect(fcm.register(caller, fid)).rejects.toMatchObject({
				code: 'VALIDATION_FAILED',
				message: `fid: ${message}`,
				details: { issues: [{ path: ['fid'], message }] },
			})
		}
		expect(await saved()).toStrictEqual([])
		expect(await fcm.register(caller, 'a'.repeat(512))).toBe(true)
	})

	it('refuses a caller with no session, as a bug', async () => {
		const { ada, fake } = await running()
		const anonymous = { kind: 'anonymous' as const }
		for (const caller of [anonymous, { kind: 'user' as const, user: ada }]) {
			await expect(fcm.register(caller, fake.device())).rejects.toThrow(
				'fcm.register needs a caller signed in with a session.',
			)
		}
		await expect(fcm.unregister(anonymous)).rejects.toThrow(
			'fcm.unregister needs a caller signed in with a session.',
		)
	})

	it('saves nothing without a service account, which is said once', async () => {
		const { ada, fake, logs } = await running('none')
		const { caller } = await openSession(ada)
		expect(await fcm.register(caller, fake.device())).toBe(false)
		expect(await saved()).toStrictEqual([])
		expect(logs).toStrictEqual([
			[
				'warn',
				'fcmPlugin() has no service account: devices are not registered and nothing is sent.',
			],
		])
	})

	it('runs while the application runs', async () => {
		const { ada, fake } = await running()
		const { caller } = await openSession(ada)
		await stop()
		stop = async () => undefined
		const rest = 'runs while an application with fcmPlugin() runs.'
		await expect(fcm.register(caller, fake.device())).rejects.toThrow(
			`fcm.register ${rest}`,
		)
		await expect(fcm.unregister(caller)).rejects.toThrow(
			`fcm.unregister ${rest}`,
		)
		await expect(fcm.send([], { title: '', body: '' })).rejects.toThrow(
			`fcm.send ${rest}`,
		)
	})
})

describe('fcm.unregister', () => {
	it('deletes the device of the caller’s session, and only it', async () => {
		const { ada, fake, device } = await running()
		const { caller } = await openSession(ada)
		await fcm.register(caller, fake.device())
		const fid = await device(ada)
		await fcm.unregister(caller)
		expect(await saved()).toMatchObject([{ fid }])
		await fcm.unregister(caller)
		expect(await saved()).toHaveLength(1)
	})
})
