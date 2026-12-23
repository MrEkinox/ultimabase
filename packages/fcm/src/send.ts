// `fcm.send` (D-474 points 5 to 8): one message to each device of some
// users.
import type { Logger } from 'ultimabase'
import { FcmDevice, M } from './device.ts'
import type { Answer, Google } from './google.ts'
import { at } from './json.ts'
import type { FcmMessage, SendOptions } from './message.ts'
import { messageOf } from './message.ts'
import { runningOf } from './running.ts'

/** What became of each device. */
export interface Sent {
	/** Devices FCM took the message for; it may not have reached them yet. */
	readonly sent: number
	/** Devices deleted: their session ended, or the application left them. */
	readonly gone: number
	/** Devices FCM refused, does not know yet, or did not answer for; logged,
	 * never retried. */
	readonly failed: number
}

// How many messages are in flight at once.
const parallel = 32

/** Why FCM refused a message, without a word of the message. */
interface Refusal {
	readonly status: number
	/** FCM's error code, as `SENDER_ID_MISMATCH`, or Google's. */
	readonly code: string | undefined
	/** The message's fields FCM refused. */
	readonly fields: readonly string[]
}

const list = (value: unknown): readonly unknown[] =>
	Array.isArray(value) ? value : []

function refusalOf({ status, body }: Answer): Refusal {
	const details = list(at(body, 'error', 'details'))
	const codes = [
		...details.map((detail) => at(detail, 'errorCode')),
		at(body, 'error', 'status'),
	]
	const fields = details
		.flatMap((detail) => list(at(detail, 'fieldViolations')))
		.map((violation) => at(violation, 'field'))
	return {
		status,
		code: codes.find((code) => typeof code === 'string'),
		fields: fields.filter((field) => typeof field === 'string'),
	}
}

/** The failures of one send, logged once for each kind. */
function failures(logger: Logger) {
	const kinds = new Map<
		string,
		{ log: object; text: string; devices: number }
	>()
	return {
		add: (kind: string, log: object, text: string) => {
			const held = kinds.get(kind) ?? { log, text, devices: 0 }
			kinds.set(kind, { ...held, devices: held.devices + 1 })
		},
		log: () => {
			for (const { log, text, devices } of kinds.values()) {
				logger.warn({ ...log, devices }, text)
			}
		},
	}
}

type Outcome = 'sent' | 'gone' | 'failed'

/** Sends to each FID, with `parallel` workers sharing the list. */
async function delivered(
	google: Google,
	logger: Logger,
	message: Readonly<Record<string, unknown>>,
	devices: ReadonlyMap<string, Date>,
	settled: number,
): Promise<ReadonlyMap<string, Outcome>> {
	let current = await google.token()
	let refused = false
	const failed = failures(logger)
	const one = async (fid: string, registered: Date): Promise<Outcome> => {
		try {
			// A send may outlast its token; one FCM refused, it asks for no other.
			if (!refused) current = await google.token()
			const token = current
			const answer = await google.send(
				token,
				JSON.stringify({ message: { ...message, fid } }),
			)
			if (answer.status === 200) return 'sent'
			const refusal = refusalOf(answer)
			if (refusal.code === 'UNREGISTERED' && registered.getTime() <= settled) {
				return 'gone'
			}
			// 401 is also a missing APNs key, which another token does not mend.
			if (refusal.code === 'UNAUTHENTICATED') {
				refused = true
				google.forget(token)
			}
			failed.add(
				JSON.stringify(refusal),
				refusal,
				'FCM refused a notification.',
			)
		} catch (error) {
			const kind = error instanceof Error ? error.message : ''
			failed.add(kind, { err: error }, 'FCM did not answer.')
		}
		return 'failed'
	}
	const outcomes = new Map<string, Outcome>()
	const queue = devices.entries()
	const worker = async () => {
		for (const [fid, registered] of queue) {
			outcomes.set(fid, await one(fid, registered))
		}
	}
	const workers = Math.min(parallel, devices.size)
	await Promise.all(Array.from({ length: workers }, worker))
	failed.log()
	return outcomes
}

/**
 * The devices of `userIds` whose session lives, each FID with when it was
 * last registered; the others are deleted.
 */
async function liveDevices(userIds: readonly string[]) {
	const devices = await FcmDevice.findMany(
		{ where: { user: { is: { id: { in: [...userIds] } } } } },
		M,
	)
	const { auth } = runningOf('fcm.send')
	const live = await auth.liveSessions(
		devices.map(({ sessionId }) => sessionId),
	)
	const ended = devices.flatMap(({ sessionId }) =>
		live.has(sessionId) ? [] : [sessionId],
	)
	if (ended.length > 0) {
		await FcmDevice.deleteMany({ where: { sessionId: { in: ended } } }, M)
	}
	const registered = new Map(
		devices.flatMap(({ sessionId, fid, updatedAt }) =>
			live.has(sessionId) ? [[fid, updatedAt] as const] : [],
		),
	)
	return { registered, ended: ended.length }
}

/** Sends `message` to each device of `userIds`, at most 32 at once. */
export async function send(
	userIds: readonly string[],
	message: FcmMessage,
	options: SendOptions = {},
): Promise<Sent> {
	const { google, logger } = runningOf('fcm.send')
	const written = messageOf(message, options)
	if (google === undefined || userIds.length === 0) {
		return { sent: 0, gone: 0, failed: 0 }
	}
	const { registered, ended } = await liveDevices(userIds)
	const fids = [...registered.keys()]
	if (fids.length === 0) return { sent: 0, gone: ended, failed: 0 }
	// FCM may answer that it does not know a device for some seconds after it
	// registered: only an older one has left.
	const settled = Date.now() - google.settles()
	let outcomes: ReadonlyMap<string, Outcome>
	try {
		outcomes = await delivered(google, logger, written, registered, settled)
	} catch (error) {
		// No access token: a notification does not fail what sends it.
		logger.error(
			{ err: error, devices: fids.length },
			'fcm.send sent nothing: Google gave no access token.',
		)
		return { sent: 0, gone: ended, failed: fids.length }
	}
	const having = (outcome: Outcome) =>
		fids.filter((fid) => outcomes.get(fid) === outcome)
	const left = having('gone')
	if (left.length > 0) {
		// Not one registered again since: it may only just be known to FCM.
		const updatedAt = { lte: new Date(settled) }
		await FcmDevice.deleteMany({ where: { fid: { in: left }, updatedAt } }, M)
	}
	return {
		sent: having('sent').length,
		gone: ended + left.length,
		failed: having('failed').length,
	}
}
