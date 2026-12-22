// `fcm.register` and `fcm.unregister` (D-474 point 4): the device of the
// caller's session, saved or deleted.
import type { Caller } from 'ultimabase'
import { PublicError, transaction } from 'ultimabase'
import { FcmDevice, M } from './device.ts'
import { runningOf } from './running.ts'

/** The user and session of a caller, or a bug: a token's caller has one (D-407). */
function sessionOf(caller: Caller, entry: string) {
	if (caller.kind !== 'user' || caller.session === undefined) {
		throw new Error(`${entry} needs a caller signed in with a session.`)
	}
	return { userId: caller.user.id, sessionId: caller.session.id }
}

/** A FID is opaque: only its length is bounded, as a client sends it. */
function checked(fid: unknown): string {
	if (typeof fid === 'string' && fid !== '' && fid.length <= 512) return fid
	const message = 'is a Firebase installation ID, 1 to 512 characters'
	throw new PublicError('VALIDATION_FAILED', `fid: ${message}`, {
		details: { issues: [{ path: ['fid'], message }] },
	})
}

/**
 * Saves the device of the caller's session, replacing the one it had; a FID
 * another session saved moves to this one. `false` without a service
 * account, saving nothing.
 */
export async function register(caller: Caller, fid: string): Promise<boolean> {
	const entry = 'fcm.register'
	const { userId, sessionId } = sessionOf(caller, entry)
	if (runningOf(entry).google === undefined) return false
	const saved = checked(fid)
	await transaction(async () => {
		// The device the session had before, as an application installed again.
		await FcmDevice.deleteMany({ where: { sessionId, fid: { not: saved } } }, M)
		// By its FID, which several tabs or sessions may register at once: the
		// upsert that comes second finds the first's row (D-417).
		const user = { connect: { id: userId } }
		await FcmDevice.upsert(
			{
				where: { fid: saved },
				create: { user, sessionId, fid: saved },
				update: { user, sessionId },
			},
			M,
		)
	})
	return true
}

/** Deletes the device of the caller's session; none is no error. */
export async function unregister(caller: Caller): Promise<void> {
	const entry = 'fcm.unregister'
	const { sessionId } = sessionOf(caller, entry)
	runningOf(entry)
	await FcmDevice.deleteMany({ where: { sessionId } }, M)
}
