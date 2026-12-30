// `@ultimabase/auth/testing` (D-507): a session for a user a test created,
// without a sign-in method or a transport.
import type { SessionCaller } from './cache.ts'
import { current, readCaller, unknown } from './caller.ts'
import { openSession as opened } from './sessions.ts'

/** A session a test opened. */
export interface TestSession {
	/** The caller a request with `token` has, for `{ as }`. */
	readonly caller: SessionCaller
	/** For a request's `Authorization: Bearer`, or a WebSocket. */
	readonly token: string
}

/**
 * Opens a session for `user`, which a sign-out, `revokeSessions` or its
 * expiry ends. `onSignIn` does not run.
 */
export async function openSession(user: {
	readonly id: string
}): Promise<TestSession> {
	const { state } = current
	if (state === undefined) {
		throw new Error(
			'openSession runs while an application with authPlugin() runs.',
		)
	}
	const { token } = await opened(user.id, state.durations)
	const read = await readCaller(token, state)
	if (read === undefined) throw unknown(user.id)
	return { caller: read.caller, token }
}
