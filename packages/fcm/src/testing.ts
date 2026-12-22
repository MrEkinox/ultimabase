// `@ultimabase/fcm/testing` (D-474 point 9): a Firebase project in memory.
// Its service account reaches it wherever a real one reaches FCM, so a test
// runs the application's own calls, and no test reaches Google.
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import type { Answer } from './google.ts'
import { addFake } from './google.ts'
import type { Record_ } from './json.ts'
import { at, isRecord, parsed } from './json.ts'

/** A message a device received. */
export interface FakeMessage {
	/** The device. */
	readonly fid: string
	readonly title: string
	readonly body: string
	readonly url: string | undefined
	readonly tag: string | undefined
	/** What the application's `data` held, without `url`. */
	readonly data: Readonly<Record<string, string>>
	/** Seconds. */
	readonly ttl: number
	readonly priority: string
	/** The whole message, as FCM received it: each platform's block. */
	readonly sent: Readonly<Record<string, unknown>>
}

/** A Firebase project in memory, until `close`. */
export interface FakeFcm {
	readonly projectId: string
	/** Its service account: hand it to `fcmPlugin`. */
	readonly serviceAccount: string
	/** A new device's Firebase installation ID. */
	device(): string
	/** Each message received, in order. */
	readonly messages: readonly FakeMessage[]
	/** The application left `fid`: FCM answers that it is not registered. */
	gone(fid: string): void
	/** FCM answers that it is unavailable for `fid`. */
	fails(fid: string): void
	/** Stops its service account from reaching it. */
	close(): void
}

const text = (value: unknown): string =>
	typeof value === 'string' ? value : ''

/** FCM's answer that refuses a message. */
const refused = (status: number, name: string, code: string): Answer => ({
	status,
	body: {
		error: {
			code: status,
			status: name,
			details: [
				{
					'@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError',
					errorCode: code,
				},
			],
		},
	},
})

function received(message: Record_): FakeMessage {
	const data = Object.entries(
		isRecord(message['data']) ? message['data'] : {},
	).map(([key, value]) => [key, text(value)] as const)
	const tag = at(message, 'android', 'notification', 'tag')
	const { url, ...rest } = Object.fromEntries(data)
	return {
		fid: text(message['fid']),
		title: text(at(message, 'notification', 'title')),
		body: text(at(message, 'notification', 'body')),
		url,
		tag: typeof tag === 'string' ? tag : undefined,
		data: rest,
		ttl: Number.parseInt(text(at(message, 'android', 'ttl')), 10),
		priority: text(at(message, 'android', 'priority')),
		sent: message,
	}
}

let projects = 0
// One key for the process: making one takes a tenth of a second.
let pem: string | undefined

/** A Firebase project in memory. */
export function fakeFcm(): FakeFcm {
	projects += 1
	const projectId = `fake-firebase-${projects}`
	pem ??= generateKeyPairSync('rsa', { modulusLength: 2048 })
		.privateKey.export({ type: 'pkcs8', format: 'pem' })
		.toString()
	const token = randomBytes(16).toString('hex')
	const devices = new Map<string, 'registered' | 'gone' | 'failing'>()
	const messages: FakeMessage[] = []
	const known = (fid: string): void => {
		if (!devices.has(fid)) {
			throw new Error('This device is not one fakeFcm().device() gave.')
		}
	}
	const close = addFake(projectId, async (url, headers, body) => {
		if (url.endsWith('/token')) {
			return { status: 200, body: { access_token: token, expires_in: 3599 } }
		}
		if (headers['authorization'] !== `Bearer ${token}`) {
			return refused(401, 'UNAUTHENTICATED', 'UNAUTHENTICATED')
		}
		const message = at(parsed(body), 'message')
		if (!isRecord(message)) throw new Error('FCM takes a message.')
		const device = devices.get(text(message['fid']))
		if (device === 'failing') {
			return refused(503, 'UNAVAILABLE', 'UNAVAILABLE')
		}
		if (device !== 'registered') {
			return refused(404, 'NOT_FOUND', 'UNREGISTERED')
		}
		messages.push(received(message))
		return {
			status: 200,
			body: { name: `projects/${projectId}/messages/${messages.length}` },
		}
	})
	return {
		projectId,
		serviceAccount: JSON.stringify({
			type: 'service_account',
			project_id: projectId,
			client_email: `firebase-adminsdk@${projectId}.iam.gserviceaccount.com`,
			private_key: pem,
		}),
		device: () => {
			// 22 characters, as Firebase's.
			const fid = `c${randomBytes(16).toString('base64url').slice(1)}`
			devices.set(fid, 'registered')
			return fid
		},
		messages,
		gone: (fid) => {
			known(fid)
			devices.set(fid, 'gone')
		},
		fails: (fid) => {
			known(fid)
			devices.set(fid, 'failing')
		},
		close,
	}
}
