// `authPlugin()` (D-112, D-113): the caller of each request from its
// session, the API sign-in methods open sessions and link accounts with, and
// its functions and command.
import type { Http } from '@ultimabase/http'
import { httpPlugin } from '@ultimabase/http'
import type {
	Client,
	Identity,
	OutputSpec,
	PluginOf,
	PluginTypes,
	QueryOptions,
	Register,
	UseOf,
	UserOf,
} from 'ultimabase'
import {
	definePlugin,
	isLocalHost,
	master,
	PublicError,
	Refused,
	transaction,
} from 'ultimabase'
import { recordingRuns } from 'ultimabase/internal'
import manifest from '../package.json' with { type: 'json' }
import {
	accountOf,
	AuthAccount,
	linkAccount,
	subjectOf,
	unlinkAccount,
} from './accounts.ts'
import type { Cache, Read } from './cache.ts'
import { cacheOf, droppedUser, live } from './cache.ts'
import type { Users } from './functions.ts'
import { authFunctions, callerTokens, needsCookies } from './functions.ts'
import { selfOrMaster } from './rules.ts'
import type { Durations, Opened } from './sessions.ts'
import {
	AuthSession,
	closeSession,
	durationsOf,
	liveSessions,
	openSession,
	revokeSessions,
	sessionOf,
} from './sessions.ts'
import type { Cookie } from './token.ts'
import { bearerOf, cookieAge, cookieOf, cookieTokenOf } from './token.ts'

export type { Opened } from './sessions.ts'

/** The session a user caller was read from (D-407). */
export interface CallerSession {
	/** The session's id, never its token. */
	readonly id: string
}

declare module 'ultimabase' {
	interface UserCallerKeys {
		/**
		 * The session of the token the caller was read from; `undefined` for
		 * a user caller no token built, as `asUser` (D-407). Optional, so that
		 * a caller written by hand compiles.
		 */
		readonly session?: CallerSession | undefined
	}
}

/** What auth offers the sign-in methods (D-33, D-112, D-113). */
export interface AuthApi {
	/**
	 * Opens a session for `userId`, and sets its cookie when a transport's
	 * `client` is given, ending the session the cookie it replaces held.
	 * `method` is the sign-in method's name, which `onSignIn` reads (D-410).
	 */
	signIn(userId: string, client?: Client, method?: string): Promise<Opened>
	/** Ends every session of a user. */
	revokeSessions(userId: string): Promise<void>
	/** Refuses a user command unless `caller` is Master or the user `id`. */
	selfOrMaster: typeof selfOrMaster
	/** Refuses a WebSocket's `client`, which sets no cookie (D-354). */
	needsCookies: typeof needsCookies
	/** Links `userId` to `subject` of `method`; a taken pair is a `UNIQUE_VIOLATION`. */
	linkAccount(userId: string, method: string, subject: string): Promise<void>
	/** The user `subject` of `method` signs in as, if any. */
	accountOf(
		method: string,
		subject: string,
	): Promise<{ readonly userId: string } | undefined>
	/** The subject `userId` is known by to `method`, if linked (D-117). */
	subjectOf(userId: string, method: string): Promise<string | undefined>
	/** Unlinks `userId`'s account of `method`; none linked is no error (D-162). */
	unlinkAccount(userId: string, method: string): Promise<void>
	/** The ids, among `ids`, of the sessions still live (D-407). */
	liveSessions(ids: readonly string[]): Promise<ReadonlySet<string>>
}

/** What `onSignIn` receives (D-410). */
export interface SignIn {
	/** The user's row, read as Master. */
	readonly user: UserOf<Register>
	/** The transport's client; `undefined` when server code signs in. */
	readonly client: Client | undefined
	/** The sign-in method's name, as `linkAccount` takes it, if given. */
	readonly method: string | undefined
}

/** `authPlugin()`'s options (D-165, D-410). */
export interface AuthOptions {
	/** How long sessions last, in milliseconds: 30 and 365 days by default. */
	readonly sessions?: Partial<Durations>
	/**
	 * Runs before any sign-in method opens a session, in its transaction: a
	 * throw refuses the sign-in and rolls back what the function wrote.
	 */
	readonly onSignIn?: (signIn: SignIn) => void | Promise<void>
}

/** auth's commands on the user model (D-113). */
export interface AuthCommands {
	/** Ends every session of the user, as Master or as the user. */
	revokeSessions(
		where: { readonly id: string },
		options?: QueryOptions,
	): Promise<void>
}

/** auth's types (D-57). */
export interface Auth extends PluginTypes {
	readonly name: 'auth'
	readonly requires: Http
	readonly appOptions: AuthOptions
	readonly api: AuthApi
	readonly commands: AuthCommands
}

/** The models `defineUser` returned, each with its output `User`, or `null`. */
export const userModels: WeakMap<object, OutputSpec> = new WeakMap()

/** What each running application's auth reads, by its context. */
interface State {
	readonly cookie: Cookie
	readonly users: Users
	readonly durations: Durations
	/** The callers by token, while nothing changes them (D-332). */
	readonly cache: Cache
}
const states = new WeakMap<object, State>()
/** The contexts whose insecure cookie was warned about (D-115). */
const warned = new WeakSet<object>()

const M = { as: master }

function stateOf(context: object): State {
	const state = states.get(context)
	if (state === undefined) throw new Error('auth has not started.')
	return state
}

/** The one user model among the application's models (D-62). */
function usersOf(
	models: readonly {
		readonly schema: { readonly name: string }
		readonly queries: Users['queries']
		readonly virtuals: readonly { name: string; default: boolean }[]
	}[],
): Users & { readonly name: string } {
	// The kernel refuses two user models (D-189).
	const [first] = models.flatMap(({ schema, queries, virtuals }) => {
		const output = userModels.get(queries)
		// The caller's row is its type: stored fields, no virtual (#442).
		const defaults = virtuals.filter((v) => v.default)
		const omit = Object.fromEntries(defaults.map((v) => [v.name, true]))
		return output === undefined
			? []
			: [{ name: schema.name, queries, output, omit }]
	})
	if (first === undefined) {
		throw new Refused(
			'authPlugin() needs a user model: declare it with defineUser.',
		)
	}
	return first
}

const unknown = (userId: string): PublicError =>
	new PublicError('NOT_FOUND', `User ${userId} does not exist.`)

/** Runs `onSignIn` on the user `userId`, then opens its session (D-410). */
async function guarded(
	onSignIn: NonNullable<AuthOptions['onSignIn']>,
	{ users, durations }: Pick<State, 'users' | 'durations'>,
	{ userId, client, method }: { userId: string } & Omit<SignIn, 'user'>,
): Promise<Opened> {
	return transaction(async () => {
		// A transport's queries are untyped; this is the user model's row.
		const user: unknown = await users.queries.findUnique(
			{ where: { id: userId }, omit: users.omit },
			M,
		)
		if (user === null) {
			throw unknown(userId)
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the user model is the one the application registers (D-62, D-80).
		await onSignIn({ user: user as UserOf<Register>, client, method })
		return openSession(userId, durations)
	})
}

/** Freezes a row and the `json` its fields hold (D-332). */
function freeze(value: unknown): void {
	if (typeof value !== 'object' || value === null) return
	Object.freeze(value)
	for (const held of Object.values(value)) freeze(held)
}

/** A session token's caller, read; `undefined` for an unknown one. */
async function readCaller(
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
	const kept = {
		kind: 'user' as const,
		user: row,
		session: Object.freeze({ id }),
	}
	const caller: Identity = Object.freeze(kept)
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
async function callerOf(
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

const auth = definePlugin<Auth>({
	name: 'auth',
	manifest,
	// The model of `defineUser` is the user model (D-189).
	userModel: true,
	requires: { http: httpPlugin },
	models: [AuthSession, AuthAccount],
	hooks: {
		// Its sessions and accounts cascade (D-333); this process's callers
		// of the user go at once, the others' when the feed tells them.
		afterDelete: ({ record }) => {
			droppedUser(record.id)
		},
	},
	commands: ({ queries }) => ({
		revokeSessions: async ({ id }, options) => {
			selfOrMaster(options?.as, id, 'revokeSessions')
			await revokeSessions(id)
			// The sessions of a user in the trash are kept (D-333): say so.
			if ((await queries.count({ where: { id } }, M)) === 0) throw unknown(id)
		},
	}),
	// Its own cookie and user model: this context is not the API's.
	functions: ({ models }) => authFunctions(cookieOf(), usersOf(models)),
	// Built before any plugin starts, so before the server listens.
	api: (context) => {
		const cookie = cookieOf()
		const durations = durationsOf(context.options.sessions)
		const users = usersOf(context.models)
		const cache = cacheOf(users.name)
		states.set(context, { cookie, users, durations, cache })
		// The cookie goes when its session can live no longer.
		const maxAge = Math.min(Math.ceil(durations.longest / 1000), cookieAge)
		return {
			signIn: async (userId, client, method) => {
				needsCookies(client)
				const replaced = client?.cookies.get(cookie.name)
				const { onSignIn } = context.options
				const opened = await (onSignIn === undefined
					? openSession(userId, durations)
					: guarded(onSignIn, { users, durations }, { userId, client, method }))
				client?.cookies.set(cookie.name, opened.token, {
					...cookie.options,
					maxAge,
				})
				// The cookie it replaces would leave a session nobody can end (D-115).
				if (replaced !== undefined) await closeSession(replaced)
				return opened
			},
			revokeSessions,
			selfOrMaster,
			needsCookies,
			linkAccount,
			accountOf,
			subjectOf,
			unlinkAccount,
			liveSessions,
		}
	},
	// A sign-in method requires auth: without one, nobody signs in (D-164).
	start: (context) => {
		live.add(stateOf(context).cache)
		const { dependents, logger } = context
		if (dependents.length > 0) return
		logger.warn(
			'authPlugin() has no sign-in method: add one, as passwordPlugin().',
		)
	},
	stop: (context) => {
		live.delete(stateOf(context).cache)
	},
	// What a commit changed, on this server or another, as the feed tells it.
	changed: (changes, context) => states.get(context)?.cache.changed(changes),
	lost: (context) => states.get(context)?.cache.lost(),
	missed: (context) => states.get(context)?.cache.missed(),
	identify: async (request, context) => {
		const state = stateOf(context)
		const { cookie } = state
		const { hostname } = new URL(request.url)
		if (
			!cookie.options.secure &&
			!warned.has(context) &&
			!isLocalHost(hostname)
		) {
			warned.add(context)
			context.logger.warn(
				`auth serves ${hostname} a session cookie without Secure: set NODE_ENV=production.`,
			)
		}
		const bearer = bearerOf(request)
		if (bearer !== undefined) {
			const caller = await callerOf(bearer, state, context.expires)
			if (caller !== undefined) return caller
			throw new PublicError(
				'UNAUTHENTICATED',
				'The session expired or was revoked: sign in again.',
			)
		}
		// A stale cookie is anonymous: it must not lock a browser out of
		// signing in again (D-112).
		const token = cookieTokenOf(request, cookie)
		if (token === undefined) return undefined
		return callerOf(token, state, context.expires)
	},
})

/** Sessions and the caller of each request; it requires `httpPlugin()`. */
export const authPlugin: PluginOf<Auth> = auth.plugin
/** auth's entry in the user model's `use`, which `defineUser` adds. */
export const authUse: UseOf<Auth> = auth.use
