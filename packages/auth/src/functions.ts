// auth's functions (D-113, D-411): `signOut`, which ends the request's session
// and clears its cookie, and `viewer` for each user model, `userViewer`, the
// caller's user read again as the caller.
import type {
	Client,
	FunctionShape,
	ModelQueries,
	OutputSpec,
	UserFunctions,
} from 'ultimabase'
import { allow, defineFunction, PublicError, userOf } from 'ultimabase'
import { closeSession } from './sessions.ts'
import type { Cookie } from './token.ts'

/** Each session's token, by the user row `identify` read for it (D-121). */
export const callerTokens: WeakMap<object, string> = new WeakMap()

/** A user model listing auth: its name, kind, queries and output (D-411). */
export interface Users {
	readonly name: string
	readonly kind: string
	readonly queries: ModelQueries
	/** Its output `User`, or `null`. */
	readonly output: OutputSpec
}

/** Refuses signing in or out over a WebSocket: it sets no cookie (D-354). */
export function needsCookies(client: Client | undefined): void {
	if (client?.cookies.settable !== false) return
	throw new PublicError('BAD_REQUEST', 'Signing in or out needs HTTP.')
}

/** `signOut`, public, for a caller of any of the user models `models`. */
export function signOutFunction(
	cookie: Cookie,
	models: readonly string[],
): FunctionShape {
	return defineFunction({
		name: 'signOut',
		run: async ({ caller, client }) => {
			needsCookies(client)
			client?.cookies.clear(cookie.name, cookie.options)
			const token = 'user' in caller ? callerTokens.get(caller.user) : undefined
			if (token !== undefined) await closeSession(models, token)
			// A Bearer's request may carry another session's cookie: it ends too.
			const held = client?.cookies.get(cookie.name)
			if (held !== undefined && held !== token) await closeSession(models, held)
		},
	}).with({ access: allow.public })
}

/** `viewer` of one user model, public: `null` for any other caller. */
export function viewerFunction(
	user: UserFunctions,
	users: Users,
): FunctionShape {
	return defineFunction({
		name: user.name('viewer'),
		query: true,
		output: users.output,
		run: async ({ caller }) => {
			const self = userOf(caller)
			return self?.model === users.name
				? users.queries.findUnique({ where: { id: self.id } }, { as: caller })
				: null
		},
	}).with({ access: allow.public })
}
