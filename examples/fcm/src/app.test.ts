// Uses the application as a device does, each test on a new in-memory
// database: sign up, register, then receive what the server sends, from a
// Firebase project kept in memory. Its short regions are shown on the page
// (D-282).
import { openSession } from '@ultimabase/auth/testing'
import { fcm } from '@ultimabase/fcm'
import { fakeFcm } from '@ultimabase/fcm/testing'
import { testApplication } from '@ultimabase/testing'
import { asMaster } from 'ultimabase'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { registerDevice } from './functions.ts'
import { User } from './user.ts'

//#region fake
// A Firebase project in memory: its service account reaches it, and no test
// reaches Google. The application reads the key when `app.ts` loads.
const firebase = fakeFcm()
vi.stubEnv('FCM_SERVICE_ACCOUNT', firebase.serviceAccount)
const { app } = await import('./app.ts')
const server = testApplication(app)
//#endregion

/** A function's answer over REST, as a device calls it. */
async function call(name: string, body: object, token = ''): Promise<unknown> {
	const response = await fetch(`${server.url}/api/functions/${name}`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			...(token === '' ? {} : { authorization: `Bearer ${token}` }),
		},
		body: JSON.stringify(body),
	})
	return response.json()
}

const signedUp = z.object({
	token: z.string(),
	user: z.object({ id: z.string() }),
})

/** A new user's id and token, and their device. */
async function registered(email: string) {
	const input = { email, password: 'correct horse' }
	const { token, user } = z.parse(signedUp, await call('signUp', { input }))
	const fid = firebase.device()
	expect(await call('registerDevice', { fid }, token)).toBe(true)
	return { id: user.id, token, fid }
}

const received = (fid: string) =>
	firebase.messages.filter((each) => each.fid === fid)

it('sends to the devices of the users, and to no other', async () => {
	const ada = await registered('ada@example.com')
	const grace = await registered('grace@example.com')
	//#region send-test
	const message = { title: 'New message', body: 'Hello', tag: 'chat-1' }
	const sent = await fcm.send([ada.id], message)
	expect(sent).toEqual({ sent: 1, gone: 0, failed: 0 })
	expect(firebase.messages.at(-1)).toMatchObject({ fid: ada.fid, ...message })
	//#endregion
	expect(received(grace.fid)).toEqual([])
})

it('registers a device without a sign-up, from a session of its own', async () => {
	//#region session
	const ada = await User.create({ data: { name: 'Ada' } }, asMaster)
	const { caller, token } = await openSession(ada)

	// fcm ties the device to the caller's session.
	const fid = firebase.device()
	await registerDevice.run({ fid }, { as: caller })
	const message = { title: 'New message', body: 'Hello' }
	await fcm.send([ada.id], message)
	expect(firebase.messages.at(-1)).toMatchObject({ fid, ...message })
	//#endregion

	// The same session, over HTTP.
	expect(await call('testPush', {}, token)).toMatchObject({ sent: 1 })
})

it("sends each platform's own settings", async () => {
	const ada = await registered('ada@example.com')
	//#region platforms
	await fcm.send([ada.id], {
		title: 'New message',
		body: 'Grace wrote to you.',
		apns: { payload: { aps: { badge: 3 } } },
		android: { notification: { channel_id: 'messages' } },
		webpush: { notification: { icon: '/icon.png' } },
	})
	//#endregion
	expect(received(ada.fid)[0]?.sent).toMatchObject({
		// The plugin's own default stays beside them.
		apns: { payload: { aps: { badge: 3, sound: 'default' } } },
		android: { priority: 'high', notification: { channel_id: 'messages' } },
		webpush: { notification: { icon: '/icon.png' } },
	})
})

it('sends a test to the caller, from the button', async () => {
	const ada = await registered('ada@example.com')
	expect(await call('testPush', {}, ada.token)).toEqual({
		sent: 1,
		gone: 0,
		failed: 0,
	})
	expect(received(ada.fid)).toMatchObject([
		{ title: 'Notifications are on', url: '/settings', ttl: 60 },
	])
})

it('forgets an application removed, or a device turned off', async () => {
	const ada = await registered('ada@example.com')
	const grace = await registered('grace@example.com')
	await call('unregisterDevice', {}, grace.token)
	//#region gone-test
	// The user removed the application from the device.
	firebase.gone(ada.fid)
	const message = { title: 'New message', body: 'Hello' }
	expect(await fcm.send([ada.id], message)).toEqual({
		sent: 0,
		gone: 1,
		failed: 0,
	})
	//#endregion
	expect(await fcm.send([ada.id, grace.id], message)).toEqual({
		sent: 0,
		gone: 0,
		failed: 0,
	})
})

it('registers the devices of signed-in users only', async () => {
	expect(
		await call('registerDevice', { fid: firebase.device() }),
	).toMatchObject({ code: 'ACCESS_DENIED' })
})
