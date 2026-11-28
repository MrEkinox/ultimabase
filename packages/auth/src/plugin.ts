// `authPlugin()` (D-112, D-113): the caller of each request from its
// session, the API sign-in methods open sessions and link accounts with, and
// its functions and command.
import { httpPlugin } from '@ultimabase/http'
import type {
	ExposedModel,
	Identity,
	OutputSpec,
	PluginOf,
	UseOf,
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
import {
	callerTokens,
	needsCookies,
	signOutFunction,
	viewerFunction,
} from './functions.ts'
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
import type { Auth, AuthOptions, CallerSession, SignIn } from './types.ts'
import { bearerOf, cookieAge, cookieOf, cookieTokenOf } from './token.ts'

export type {
	Auth,
	AuthApi,
	AuthCommands,
	AuthOptions,
	CallerSession,
	SignIn,
} from './types.ts'
export type { Opened } from './sessions.ts'

/** The models `defineUser` returned, each with its output `User`, or `null`. */
export const userModels: WeakMap<object, OutputSpec> = new WeakMap()

/** What each running application's auth reads, by its context. */
interface State {
	readonly cookie: Cookie
	/** The user models listing auth, by name (D-411). */
	readonly users: ReadonlyMap<string, Users>
	readonly durations: Durations
	/** The callers by token, while nothing changes them (D-332). */
	readonly cache: Cache
}
const states = new WeakMap<object, State>()
/** The contexts whose insecure cookie was warned about (D-115). */
const warned = new WeakSet<object>()
/** The session each user row read from a token belongs to (D-407). */
const rowSessions = new WeakMap<object, CallerSession>()

const M = { as: master }

function stateOf(context: object): State {
	const state = states.get(context)
	if (state === undefined) throw new Error('auth has not started.')
	return state
}

/** A user model listing auth, as `defineUser` declared it (D-62, D-411). */
function usersFrom({ schema, kind, queries }: ExposedModel): Users {
	const output = userModels.get(queries)
	if (output === undefined || kind === undefined) {
		throw new Refused(`${schema.name}: declare a user model with defineUser.`)
	}
	return { name: schema.name, kind, queries, output }
}

/** The user models listing auth, by name (D-411). */
const usersOf = (models: readonly ExposedModel[]): Map<string, Users> =>
	new Map(
		models
			.filter(({ used }) => used)
			.map((model) => [model.schema.name, usersFrom(model)]),
	)

/** Runs `onSignIn` on the user `userId`, then opens its session (D-410). */
async function guarded(
	onSignIn: NonNullable<AuthOptions['onSignIn']>,
	users: Users,
	durations: Durations,
	{
		userId,
		client,
		method,
	}: { userId: string } & Omit<SignIn, 'kind' | 'user'>,
): Promise<Opened> {
	return transaction(async () => {
		// A transport's queries are untyped; this is the user model's row.
		const user: unknown = await users.queries.findUnique(
			{ where: { id: userId } },
			M,
		)
		if (user === null) {
			throw new PublicError(
				'NOT_FOUND',
				`${users.name} ${userId} does not exist.`,
			)
		}
		const { kind } = users
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the row of the user model of the kind `kind`, as the application registers it (D-411).
		await onSignIn({ kind, user, client, method } as SignIn)
		return openSession(users.name, userId, durations)
	})
}

/** A session token's caller, read; `undefined` for an unknown one. */
async function readCaller(
	token: string,
	{ users, durations }: State,
): Promise<Read | undefined> {
	const session = await sessionOf(token, [...users.keys()], durations)
	const model = session && users.get(session.model)
	if (session === undefined || model === undefined) return undefined
	// A transport's queries are untyped; this is the user model's row.
	const user: unknown = await model.queries.findUnique(
		{ where: { id: session.userId } },
		M,
	)
	if (user === null || typeof user !== 'object') return undefined
	// Every request the cache gives it to reads the same row (D-332).
	Object.freeze(user)
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the row of the user model of the kind `kind`, as the application registers it (D-411).
	const caller = { kind: model.kind, user } as Identity & { user: object }
	// The completed caller keeps this row (D-121).
	callerTokens.set(user, token)
	const { id, userId, expiresAt, renewAt } = session
	rowSessions.set(user, Object.freeze({ id }))
	const subject = `${model.name}:${userId}`
	return { caller, sessionId: id, subject, expiresAt, renewAt }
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
		afterDelete: ({ name, record }) => {
			droppedUser(name, record.id)
		},
	},
	// The row Identify read keeps its session; any other row has none.
	caller: ({ user }) => ({ session: rowSessions.get(user) }),
	commands: ({ name }) => ({
		revokeSessions: async ({ id }, options) => {
			selfOrMaster(options?.as, name, id, 'revokeSessions')
			await revokeSessions(name, id)
		},
	}),
	// Its own cookie and user models: this context is not the API's.
	functions: ({ models }) => [
		signOutFunction(cookieOf(), [...usersOf(models).keys()]),
	],
	userFunctions: (user) => [viewerFunction(user, usersFrom(user.model))],
	// Built before any plugin starts, so before the server listens.
	api: (context) => {
		const cookie = cookieOf()
		const durations = durationsOf(context.options.sessions)
		const users = usersOf(context.models)
		const names = [...users.keys()]
		const cache = cacheOf(names)
		states.set(context, { cookie, users, durations, cache })
		// The cookie goes when its session can live no longer.
		const maxAge = Math.min(Math.ceil(durations.longest / 1000), cookieAge)
		return {
			signIn: async (model, userId, client, method) => {
				const user = users.get(model)
				if (user === undefined) {
					throw new Refused(
						`auth signs in users of a model whose use lists it, not ${model}.`,
					)
				}
				needsCookies(client)
				const replaced = client?.cookies.get(cookie.name)
				const { onSignIn } = context.options
				const opened = await (onSignIn === undefined
					? openSession(model, userId, durations)
					: guarded(onSignIn, user, durations, { userId, client, method }))
				client?.cookies.set(cookie.name, opened.token, {
					...cookie.options,
					maxAge,
				})
				// The cookie it replaces would leave a session nobody can end (D-115).
				if (replaced !== undefined) await closeSession(names, replaced)
				return opened
			},
			revokeSessions,
			selfOrMaster,
			needsCookies,
			linkAccount,
			accountOf,
			subjectOf,
			unlinkAccount,
			liveSessions: async (ids) => liveSessions(names, ids),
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
