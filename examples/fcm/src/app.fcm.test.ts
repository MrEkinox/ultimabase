// The example against a real Firebase project (D-474 point 10), with `yarn
// test:fcm` and FCM_SERVICE_ACCOUNT: what the fake cannot prove, that a
// browser registers with Firebase's SDK, that FCM takes the plugin's
// message, and that the service worker shows it. CI runs it each night and
// on every run of `main`, never on a pull request.
import { fcm } from '@ultimabase/fcm'
import { testApplication } from '@ultimabase/testing'
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	it,
	vi,
} from 'vitest'
import { z } from 'zod'
import { app } from './app.ts'
import { opened } from './test/browser.ts'
import { project } from './test/project.ts'

const server = testApplication(app)
let browser: Awaited<ReturnType<typeof opened>>

beforeAll(async () => {
	if (process.env['FCM_SERVICE_ACCOUNT'] === undefined) {
		throw new Error(
			'yarn test:fcm needs FCM_SERVICE_ACCOUNT: the JSON key of the Firebase project src/test/project.ts names.',
		)
	}
	browser = await opened(project, () => server.url)
})
afterAll(async () => browser?.close())
beforeEach(async () => browser.load())
afterEach(() => {
	vi.useRealTimers()
})

const waiting = { timeout: 60_000, interval: 1000 }

/** A function's answer over REST. */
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

/** A new user, their browser registered as the page does it. */
async function enabled(): Promise<{ id: string; token: string }> {
	const input = { email: 'ada@example.com', password: 'correct horse' }
	const { token, user } = z.parse(
		z.object({ token: z.string(), user: z.object({ id: z.string() }) }),
		await call('signUp', { input }),
	)
	const saved = browser.page.waitForResponse(
		'**/api/functions/registerDevice',
		waiting,
	)
	expect(
		await browser.page.evaluate(
			`front.enableNotifications(${JSON.stringify(token)})`,
		),
	).toBe(true)
	expect(await (await saved).json()).toBe(true)
	return { id: user.id, token }
}

it('shows in the browser what the server sends, until turned off', async () => {
	const { token } = await enabled()
	// Sent until shown: Firebase may lose a new device's first messages.
	await vi.waitFor(async () => {
		expect(await call('testPush', {}, token)).toEqual({
			sent: 1,
			gone: 0,
			failed: 0,
		})
		expect(await browser.shown()).toEqual([
			{
				title: 'Notifications are on',
				body: 'This device receives them.',
				tag: 'test',
				url: '/settings',
			},
		])
	}, waiting)
	await browser.page.evaluate(
		`front.disableNotifications(${JSON.stringify(token)})`,
	)
	expect(await call('testPush', {}, token)).toEqual({
		sent: 0,
		gone: 0,
		failed: 0,
	})
})

it('deletes a device Firebase no longer knows', async () => {
	const { token } = await enabled()
	// The browser leaves Firebase, and the application does not hear of it.
	await browser.page.route('**/api/functions/unregisterDevice', async (route) =>
		route.fulfill({ status: 200, json: null }),
	)
	await browser.page.evaluate(
		`front.disableNotifications(${JSON.stringify(token)})`,
	)
	await browser.page.unroute('**/api/functions/unregisterDevice')
	// Kept while it is new, as Firebase may not know it yet.
	await vi.waitFor(async () => {
		expect(await call('testPush', {}, token)).toEqual({
			sent: 0,
			gone: 0,
			failed: 1,
		})
	}, waiting)
	vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 })
	expect(await call('testPush', {}, token)).toEqual({
		sent: 0,
		gone: 1,
		failed: 0,
	})
	expect(await call('testPush', {}, token)).toEqual({
		sent: 0,
		gone: 0,
		failed: 0,
	})
})

it('counts a message Firebase refuses as failed, and keeps the device', async () => {
	const { id, token } = await enabled()
	const message = { title: 'Hello', body: 'World', android: { ttl: 'soon' } }
	expect(await fcm.send([id], message)).toEqual({ sent: 0, gone: 0, failed: 1 })
	await vi.waitFor(async () => {
		expect(await call('testPush', {}, token)).toEqual({
			sent: 1,
			gone: 0,
			failed: 0,
		})
	}, waiting)
})
