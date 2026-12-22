// `fcm.send` (D-474 points 5 to 8): each live device gets the message, an
// ended session or an uninstalled application deletes its device, and a
// failure is logged without the message.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fcm } from './fcm.ts'
import { addFake } from './google.ts'
import { M, revoked, saved, signedIn, started, User } from './test/app.ts'

let stop = async () => undefined as void
afterEach(async () => {
	vi.useRealTimers()
	await stop()
	stop = async () => undefined
})

async function running(serviceAccount?: 'none') {
	const app = await started(serviceAccount)
	stop = app.stop
	return app
}

const message = { title: 'New message', body: 'Ada wrote to you.' }
const fids = async () => (await saved()).map(({ fid }) => fid)

/** FCM's refusal: its status, Google's name and FCM's code. */
const refusal = (status: number, name: string, ...details: object[]) => ({
	status,
	body: {
		error: { code: status, message: 'quotes Ada', status: name, details },
	},
})

describe('fcm.send', () => {
	it('sends the message to each device of the users, and no other', async () => {
		const { ada, fake, logs, device } = await running()
		const bob = await User.create({ data: { email: 'bob@example.com' } }, M)
		const eve = await User.create({ data: { email: 'eve@example.com' } }, M)
		const devices = [
			await device(ada.id),
			await device(ada.id),
			await device(bob.id),
		]
		await device(eve.id)
		const full = {
			...message,
			url: '/inbox',
			tag: 'inbox',
			data: { chat: '7' },
		}
		expect(await fcm.send([ada.id, bob.id], full)).toStrictEqual({
			sent: 3,
			gone: 0,
			failed: 0,
		})
		expect(fake.messages.map(({ fid }) => fid).toSorted()).toStrictEqual(
			devices.toSorted(),
		)
		expect(fake.messages).toMatchObject(
			devices.map(() => ({ ...full, ttl: 86_400, priority: 'high' })),
		)
		expect(logs).toStrictEqual([])
	})

	it('deletes the devices of ended sessions, and counts them gone', async () => {
		const { ada, fake, device } = await running()
		const bob = await User.create({ data: { email: 'bob@example.com' } }, M)
		await device(ada.id)
		await device(ada.id)
		const kept = await device(bob.id)
		await revoked(ada.id)
		expect(await fcm.send([ada.id, bob.id], message)).toStrictEqual({
			sent: 1,
			gone: 2,
			failed: 0,
		})
		expect(await fids()).toStrictEqual([kept])
		expect(fake.messages.map(({ fid }) => fid)).toStrictEqual([kept])
	})

	it('deletes a device the application was removed from', async () => {
		const { ada, fake, logs, device } = await running()
		const left = await device(ada.id)
		const kept = await device(ada.id)
		fake.gone(left)
		expect(await fcm.send([ada.id], message)).toStrictEqual({
			sent: 1,
			gone: 1,
			failed: 0,
		})
		expect(await fids()).toStrictEqual([kept])
		expect(logs).toStrictEqual([])
	})

	it('keeps a device FCM does not know yet, until it has had time to', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		const { ada, fake, logs, device } = await running()
		const caller = await signedIn(ada.id)
		const fid = await device(ada.id)
		const minutes = 60_000
		addFake(
			fake.projectId,
			async (url) =>
				url.endsWith('/token')
					? { status: 200, body: { access_token: 't', expires_in: 3599 } }
					: refusal(404, 'UNREGISTERED'),
			10 * minutes,
		)
		const unknown = { sent: 0, gone: 0, failed: 1 }
		vi.setSystemTime(Date.now() + 9 * minutes)
		expect(await fcm.send([ada.id], message)).toStrictEqual(unknown)
		expect(logs).toMatchObject([
			[
				'warn',
				{ status: 404, code: 'UNREGISTERED', devices: 1 },
				'FCM refused a notification.',
			],
		])
		// Registered again, it has as long again.
		await fcm.register(caller, fid)
		vi.setSystemTime(Date.now() + 9 * minutes)
		expect(await fcm.send([ada.id], message)).toStrictEqual(unknown)
		expect(await fids()).toStrictEqual([fid])
		vi.setSystemTime(Date.now() + minutes)
		expect(await fcm.send([ada.id], message)).toStrictEqual({
			sent: 0,
			gone: 1,
			failed: 0,
		})
		expect(await fids()).toStrictEqual([])
	})

	it('keeps a device registered again while it sent', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		const { ada, fake, device } = await running()
		const caller = await signedIn(ada.id)
		const again = await device(ada.id)
		await device(ada.id)
		vi.setSystemTime(Date.now() + 60 * 60 * 1000)
		addFake(
			fake.projectId,
			async (url, _headers, body) => {
				if (url.endsWith('/token')) {
					return { status: 200, body: { access_token: 't', expires_in: 3599 } }
				}
				// The user turns notifications on again before FCM answers.
				if (body.includes(again)) await fcm.register(caller, again)
				return refusal(404, 'UNREGISTERED')
			},
			1000,
		)
		await fcm.send([ada.id], message)
		expect(await fids()).toStrictEqual([again])
	})

	it('keeps a device FCM refuses, and logs each kind of failure once', async () => {
		const { ada, fake, logs, device } = await running()
		const first = await device(ada.id)
		const second = await device(ada.id)
		const third = await device(ada.id)
		const silent = await device(ada.id)
		const error = new Error('fetch failed')
		addFake(fake.projectId, async (url, _, body) => {
			if (url.endsWith('/token')) {
				return { status: 200, body: { access_token: 't', expires_in: 3599 } }
			}
			if (body.includes(silent)) throw error
			if (body.includes(third)) {
				return refusal(400, 'INVALID_ARGUMENT', {
					fieldViolations: [
						{ field: 'message.apns', description: 'quotes Ada' },
					],
				})
			}
			// The service account of another project: no device left.
			return refusal(403, 'PERMISSION_DENIED', {
				errorCode: 'SENDER_ID_MISMATCH',
			})
		})
		expect(await fcm.send([ada.id], message)).toStrictEqual({
			sent: 0,
			gone: 0,
			failed: 4,
		})
		expect(await fids()).toStrictEqual(
			[first, second, third, silent].toSorted(),
		)
		const text = 'FCM refused a notification.'
		expect(logs).toHaveLength(3)
		expect(logs).toContainEqual([
			'warn',
			{ status: 403, code: 'SENDER_ID_MISMATCH', fields: [], devices: 2 },
			text,
		])
		expect(logs).toContainEqual([
			'warn',
			{
				status: 400,
				code: 'INVALID_ARGUMENT',
				fields: ['message.apns'],
				devices: 1,
			},
			text,
		])
		expect(logs).toContainEqual([
			'warn',
			{ err: error, devices: 1 },
			'FCM did not answer.',
		])
	})

	it('counts every device failed when Google refuses the account', async () => {
		const { ada, fake, logs, device } = await running()
		await device(ada.id)
		await device(ada.id)
		addFake(fake.projectId, async () => ({
			status: 400,
			body: { error: 'invalid_grant', error_description: 'quotes Ada' },
		}))
		expect(await fcm.send([ada.id], message)).toStrictEqual({
			sent: 0,
			gone: 0,
			failed: 2,
		})
		expect(logs).toMatchObject([
			[
				'error',
				{
					err: { message: 'Google gave no access token: invalid_grant.' },
					devices: 2,
				},
				'fcm.send sent nothing: Google gave no access token.',
			],
		])
		expect(await fids()).toHaveLength(2)
	})

	it('sends 32 messages at once at most', async () => {
		const { ada, fake, device } = await running()
		for (let index = 0; index < 40; index += 1) await device(ada.id)
		let flying = 0
		let most = 0
		addFake(fake.projectId, async (url) => {
			if (url.endsWith('/token')) {
				return { status: 200, body: { access_token: 't', expires_in: 3599 } }
			}
			flying += 1
			most = Math.max(most, flying)
			await new Promise((resolve) => setTimeout(resolve, 5))
			flying -= 1
			return { status: 200, body: {} }
		})
		expect(await fcm.send([ada.id], message)).toMatchObject({ sent: 40 })
		expect(most).toBe(32)
	})

	it('sends nothing to no one, or without a service account', async () => {
		const none = { sent: 0, gone: 0, failed: 0 }
		const { ada, fake, device } = await running()
		await device(ada.id)
		expect(await fcm.send([], message)).toStrictEqual(none)
		await stop()
		const keyless = await running('none')
		expect(await fcm.send([keyless.ada.id], message)).toStrictEqual(none)
		expect(fake.messages).toStrictEqual([])
	})
})

/** Counts the tokens Google gives, and answers each message. */
async function counting(
	answer: { status: number; body: unknown },
	devices = 1,
) {
	const app = await running()
	for (let nth = 0; nth < devices; nth++) await app.device(app.ada.id)
	let asked = 0
	addFake(app.fake.projectId, async (url) => {
		if (!url.endsWith('/token')) return answer
		asked += 1
		return {
			status: 200,
			body: { access_token: `t${asked}`, expires_in: 3599 },
		}
	})
	const send = async () => fcm.send([app.ada.id], message)
	return { send, asked: () => asked }
}

describe('the access token', () => {
	it('is shared by sends, and asked for again before it expires', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		const { send, asked } = await counting({ status: 200, body: {} })
		await Promise.all([send(), send()])
		await send()
		expect(asked()).toBe(1)
		vi.setSystemTime(Date.now() + 54 * 60 * 1000)
		await send()
		expect(asked()).toBe(1)
		vi.setSystemTime(Date.now() + 60 * 1000)
		await send()
		expect(asked()).toBe(2)
	})

	it('is asked for again once FCM refused it', async () => {
		const { send, asked } = await counting(refusal(401, 'UNAUTHENTICATED'))
		expect(await send()).toMatchObject({ failed: 1 })
		await send()
		expect(asked()).toBe(2)
	})

	it('is kept when the project lacks Apple’s key, also a 401', async () => {
		const { send, asked } = await counting(
			refusal(401, 'UNAUTHENTICATED', { errorCode: 'THIRD_PARTY_AUTH_ERROR' }),
		)
		expect(await send()).toMatchObject({ failed: 1 })
		await send()
		expect(asked()).toBe(1)
	})

	it('is asked for again by a send that outlasts it', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		const { ada, fake, device } = await running()
		for (let nth = 0; nth < 100; nth++) await device(ada.id)
		let given = 0
		let expires = 0
		addFake(fake.projectId, async (url, headers) => {
			if (url.endsWith('/token')) {
				given += 1
				expires = Date.now() + 3600 * 1000
				const body = { access_token: `t${given}`, expires_in: 3600 }
				return { status: 200, body }
			}
			const { authorization } = headers
			const good = authorization === `Bearer t${given}` && Date.now() < expires
			vi.setSystemTime(Date.now() + 5 * 1000)
			return good ? { status: 200, body: {} } : refusal(401, 'UNAUTHENTICATED')
		})
		await fcm.send([ada.id], message)
		expect(given).toBe(1)
		// The next send takes eight minutes; its token has six left.
		vi.setSystemTime(expires - 6 * 60 * 1000)
		const sent = await fcm.send([ada.id], message)
		expect(sent).toStrictEqual({ sent: 100, gone: 0, failed: 0 })
		expect(given).toBe(2)
	})

	it('is asked for once by a send to many devices FCM refuses it for', async () => {
		const { send, asked } = await counting(refusal(401, 'UNAUTHENTICATED'), 100)
		expect(await send()).toMatchObject({ failed: 100 })
		expect(asked()).toBe(1)
	})
})
