// The FCM message a send writes (D-474 point 5): every platform shows it,
// and the application's own blocks go over the plugin's.
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { messageOf } from './message.ts'

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 })
})
afterEach(() => {
	vi.useRealTimers()
})

const message = { title: 'New message', body: 'Ada wrote to you.' }

it('shows on every platform', () => {
	const url = 'https://example.com/inbox'
	const full = { ...message, url, tag: 'inbox', data: { chat: '7' } }
	expect(messageOf(full, { ttl: 60, priority: 'normal' })).toStrictEqual({
		notification: message,
		data: { chat: '7', url },
		android: {
			priority: 'normal',
			ttl: '60s',
			notification: { tag: 'inbox' },
		},
		apns: {
			headers: {
				'apns-expiration': '1800000060',
				'apns-priority': '5',
				'apns-collapse-id': 'inbox',
			},
			payload: { aps: { sound: 'default' } },
		},
		webpush: {
			headers: { TTL: '60', Urgency: 'normal', Topic: 'inbox' },
			notification: { tag: 'inbox' },
			fcm_options: { link: url },
		},
	})
})

it('waits a day, at high priority, unless told otherwise', () => {
	expect(messageOf({ ...message, url: '/inbox' }, {})).toStrictEqual({
		notification: message,
		data: { url: '/inbox' },
		android: { priority: 'high', ttl: '86400s', notification: {} },
		apns: {
			headers: { 'apns-expiration': '1800086400', 'apns-priority': '10' },
			payload: { aps: { sound: 'default' } },
		},
		// FCM refuses a link that is not https.
		webpush: {
			headers: { TTL: '86400', Urgency: 'high' },
			notification: {},
		},
	})
	expect(messageOf(message, { ttl: 0 })).toMatchObject({
		android: { ttl: '0s' },
		apns: { headers: { 'apns-expiration': '0' } },
		webpush: { headers: { TTL: '0' } },
	})
})

it('puts the application’s blocks over its own', () => {
	const sent = messageOf(
		{
			...message,
			tag: 'inbox',
			android: { notification: { channel_id: 'chats' } },
			apns: { payload: { aps: { badge: 3, sound: 'ping.caf' } } },
			webpush: { notification: { icon: '/icon.png' }, headers: { TTL: '5' } },
		},
		{},
	)
	expect(sent).toMatchObject({
		android: {
			priority: 'high',
			notification: { tag: 'inbox', channel_id: 'chats' },
		},
		apns: {
			headers: { 'apns-priority': '10' },
			payload: { aps: { badge: 3, sound: 'ping.caf' } },
		},
		webpush: {
			headers: { TTL: '5', Urgency: 'high' },
			notification: { tag: 'inbox', icon: '/icon.png' },
		},
	})
})

/** What a header carries for a tag it cannot. */
const digest = (tag: string) =>
	createHash('sha256').update(tag).digest('base64url').slice(0, 32)

it('gives a header the digest of a tag it cannot carry', () => {
	const spaced = 'chat 42 of Ada and Bob'
	expect(messageOf({ ...message, tag: spaced }, {})).toMatchObject({
		android: { notification: { tag: spaced } },
		apns: { headers: { 'apns-collapse-id': spaced } },
		webpush: {
			headers: { Topic: digest(spaced) },
			notification: { tag: spaced },
		},
	})
	for (const tag of ['a'.repeat(65), 'é']) {
		expect(messageOf({ ...message, tag }, {})).toMatchObject({
			apns: { headers: { 'apns-collapse-id': digest(tag) } },
		})
	}
})

it('refuses what FCM cannot carry', () => {
	const room =
		4096 - message.title.length - message.body.length - 'titlebody'.length
	const long = (length: number) => ({
		...message,
		body: `${message.body}${'é'.repeat(length / 2)}`,
	})
	const largest = room - (room % 2)
	expect(messageOf(long(largest), {})).toMatchObject({ data: {} })
	expect(() => messageOf(long(largest + 2), {})).toThrow(
		`bytes, over the 4096 FCM carries.`,
	)
	for (const key of [
		'from',
		'message_type',
		'google.id',
		'gcm.notification.x',
	]) {
		expect(() => messageOf({ ...message, data: { [key]: '1' } }, {})).toThrow(
			`fcm.send: FCM keeps the data key ${key} for itself.`,
		)
	}
	expect(messageOf({ ...message, data: { fromId: '1' } }, {})).toMatchObject({
		data: { fromId: '1' },
	})
	const data: unknown = { count: 3 }
	// @ts-expect-error -- a job may compute it.
	expect(() => messageOf({ ...message, data }, {})).toThrow(
		'fcm.send: data.count is not a string.',
	)
})

it('refuses options FCM would refuse for every device', () => {
	const month = 28 * 24 * 60 * 60
	expect(messageOf(message, { ttl: month })).toMatchObject({
		android: { ttl: `${month}s` },
	})
	for (const ttl of [-1, 1.5, Number.NaN, month + 1]) {
		expect(() => messageOf(message, { ttl })).toThrow(
			'fcm.send: ttl is a number of seconds, 0 to 2419200 (four weeks).',
		)
	}
	const now: unknown = { priority: 'now' }
	// @ts-expect-error -- a job may compute it.
	expect(() => messageOf(message, now)).toThrow(
		'fcm.send: priority is normal or high.',
	)
})
