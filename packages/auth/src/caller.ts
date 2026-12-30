// The caller of a session token, read from the database (D-112), or kept
// while its session and user are unchanged (D-332).
import type { Identity, Register, UserOf } from 'ultimabase'
import { master, PublicError } from 'ultimabase'
import { recordingRuns } from 'ultimabase/internal'
import type { Cache, Read, SessionCaller } from './cache.ts'
import type { Users } from './functions.ts'
import { callerTokens } from './functions.ts'
import type { Durations } from './sessions.ts'
import { sessionOf } from './sessions.ts'
import type { Cookie } from './token.ts'

const M = { as: master }

/** What each running application's auth reads, by its context. */
export interface State {
	readonly cookie: Cookie
	readonly users: Users
	readonly durations: Durations
	/** The callers by token, while nothing changes them (D-332). */
	readonly cache: Cache
}

/** The state of the application that runs, for `openSession` (D-507). */
export const current: { state?: State | undefined } = {}

export const unknown = (userId: string): PublicError =>
	new PublicError('NOT_FOUND', `User ${userId} does not exist.`)

/** Freezes a row and the `json` its fields hold (D-332). */
function freeze(value: unknown): void {
	if (typeof value !== 'object' || value === null) return
	Object.freeze(value)
	for (const held of Object.values(value)) freeze(held)
}

/** A session token's caller, read; `undefined` for an unknown one. */
export async function readCaller(
	token: string,
	{ users, durations }: State,
): Promise<Read | undefined> {
	const session = await sessionOf(token, durations)
	if (session === undefined) return undefined
	// A transport's queries are untyped; this is the user model's row.
	const user: unknown = await users.queries.findUnique(
		{ where: { id: session.userId }, omit: users.omit },
		M,
	)
	if (user === null || typeof user !== 'object') return undefined
	// Every request the cache gives it to reads the same row (D-332).
	freeze(user)
	const { id, userId, expiresAt, renewAt } = session
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the user model is the one the application registers (D-62, D-80).
	const row = user as UserOf<Register>
	// The identity carries the session, which the kernel's completion keeps:
	// a key no row gives watches no model (D-407, D-433).
	const caller: SessionCaller = Object.freeze({
		kind: 'user',
		user: row,
		session: Object.freeze({ id }),
	})
	// The completed caller keeps this row (D-121).
	callerTokens.set(user, token)
	return { caller, sessionId: id, userId, expiresAt, renewAt }
}

/**
 * A session token's caller, until it ends; `undefined` for an unknown one.
 * The same caller serves again while its session and user are unchanged
 * and no renewal is due (D-332), and requests at once share one read,
 * except a recording, which keeps what the caller is read from (D-343).
 */
export async function callerOf(
	token: string,
	state: State,
	expires: (at: Date) => void,
): Promise<Identity | undefined> {
	const recorded = recordingRuns()
	const read = async () => readCaller(token, state)
	const found =
		(recorded ? undefined : state.cache.hit(token)) ??
		(await state.cache.through(token, read, recorded))
	if (found === undefined) return undefined
	expires(found.expiresAt)
	return found.caller
}
