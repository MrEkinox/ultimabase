// What `fcm.send` takes, and the FCM message it becomes (D-474 point 5): one
// that shows on every platform, with the application's own blocks over it.
import { createHash } from 'node:crypto'
import type { Record_ } from './json.ts'
import { isRecord } from './json.ts'

/** One of FCM's platform blocks, in FCM's own names. */
export type PlatformBlock = Readonly<Record<string, unknown>>

/** What a device shows. */
export interface FcmMessage {
	readonly title: string
	readonly body: string
	/** What a tap opens; the device reads it in the data, as `url`. */
	readonly url?: string | undefined
	/** A later message with the same tag replaces this one on screen. */
	readonly tag?: string | undefined
	/** Anything else the application reads on the device. */
	readonly data?: Readonly<Record<string, string>> | undefined
	/** FCM's `AndroidConfig`, merged over the plugin's. */
	readonly android?: PlatformBlock | undefined
	/** FCM's `ApnsConfig`, for iOS, merged over the plugin's. */
	readonly apns?: PlatformBlock | undefined
	/** FCM's `WebpushConfig`, for browsers, merged over the plugin's. */
	readonly webpush?: PlatformBlock | undefined
}

/** How FCM delivers it. */
export interface SendOptions {
	/** Seconds FCM keeps it for an offline device: a day unless set. */
	readonly ttl?: number | undefined
	/** `'normal'` may wait until the device wakes; `'high'` unless set. */
	readonly priority?: 'normal' | 'high' | undefined
}

const maxTtl = 28 * 24 * 60 * 60
const maxBytes = 4096
/** The data keys FCM keeps for itself. */
const reserved = /^(?:from$|message_type$|google\.|gcm\.)/u

/** `over` merged into `under`, object by object. */
function merged(under: Record_, over: Record_ = {}): Record_ {
	const result: Record<string, unknown> = { ...under }
	for (const [key, value] of Object.entries(over)) {
		const held = result[key]
		result[key] =
			isRecord(held) && isRecord(value) ? merged(held, value) : value
	}
	return result
}

/** `tag`, or its digest when a header takes no such text. */
const fitting = (tag: string, fits: RegExp): string =>
	fits.test(tag)
		? tag
		: createHash('sha256').update(tag).digest('base64url').slice(0, 32)

function dataOf({ data = {}, url }: FcmMessage): Record<string, string> {
	for (const [key, value] of Object.entries(data)) {
		if (reserved.test(key)) {
			throw new Error(`fcm.send: FCM keeps the data key ${key} for itself.`)
		}
		if (typeof value !== 'string') {
			throw new Error(`fcm.send: data.${key} is not a string.`)
		}
	}
	return url === undefined ? { ...data } : { ...data, url }
}

function optionsOf({ ttl = 86_400, priority = 'high' }: SendOptions) {
	if (!Number.isSafeInteger(ttl) || ttl < 0 || ttl > maxTtl) {
		throw new Error(
			`fcm.send: ttl is a number of seconds, 0 to ${maxTtl} (four weeks).`,
		)
	}
	if (priority !== 'normal' && priority !== 'high') {
		throw new Error('fcm.send: priority is normal or high.')
	}
	return { ttl, high: priority === 'high', priority }
}

/** The message for FCM, without its device; refused when it cannot be sent. */
export function messageOf(message: FcmMessage, options: SendOptions): Record_ {
	const { title, body, url, tag } = message
	const { ttl, high, priority } = optionsOf(options)
	const data = dataOf(message)
	const shown = Object.entries({ title, body, ...data })
		.flat()
		.join('')
	const bytes = Buffer.byteLength(shown)
	if (bytes > maxBytes) {
		throw new Error(
			`fcm.send: the message is ${bytes} bytes, over the ${maxBytes} FCM carries.`,
		)
	}
	const tagged = tag === undefined ? {} : { tag }
	const android = {
		priority,
		ttl: `${ttl}s`,
		notification: tagged,
	}
	const apns = {
		headers: {
			// 0 asks Apple for one attempt.
			'apns-expiration':
				ttl === 0 ? '0' : String(Math.floor(Date.now() / 1000) + ttl),
			'apns-priority': high ? '10' : '5',
			...(tag === undefined
				? {}
				: { 'apns-collapse-id': fitting(tag, /^[\x20-\x7e]{1,64}$/u) }),
		},
		payload: { aps: { sound: 'default' } },
	}
	const webpush = {
		headers: {
			TTL: String(ttl),
			Urgency: priority,
			// RFC 8030 section 5.4.
			...(tag === undefined ? {} : { Topic: fitting(tag, /^[\w-]{1,32}$/u) }),
		},
		notification: tagged,
		// Read by Firebase's own service worker; FCM takes https only.
		...(url?.startsWith('https://') === true
			? { fcm_options: { link: url } }
			: {}),
	}
	return {
		notification: { title, body },
		data,
		android: merged(android, message.android),
		apns: merged(apns, message.apns),
		webpush: merged(webpush, message.webpush),
	}
}
