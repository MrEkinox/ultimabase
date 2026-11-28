// auth's public types (D-112, D-113, D-411): the API sign-in methods use,
// the options, the command on each user model, and the caller's session.
import type { Http } from '@ultimabase/http'
import type {
	Client,
	PluginTypes,
	QueryOptions,
	UserIdentity,
} from 'ultimabase'
import type { needsCookies } from './functions.ts'
import type { selfOrMaster } from './rules.ts'
import type { Durations, Opened } from './sessions.ts'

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

/**
 * What auth offers the sign-in methods (D-33, D-112, D-113): each names the
 * user model, `'StaffMember'`, whose user it serves (D-411).
 */
export interface AuthApi {
	/**
	 * Opens a session for `userId` of `model`, and sets its cookie when a
	 * transport's `client` is given, ending the session the cookie it
	 * replaces held. `method` is the sign-in method's name, which `onSignIn`
	 * reads (D-410).
	 */
	signIn(
		model: string,
		userId: string,
		client?: Client,
		method?: string,
	): Promise<Opened>
	/** Ends every session of the user `userId` of `model`. */
	revokeSessions(model: string, userId: string): Promise<void>
	/** Refuses a user command unless `caller` is Master or that user. */
	selfOrMaster: typeof selfOrMaster
	/** Refuses a WebSocket's `client`, which sets no cookie (D-354). */
	needsCookies: typeof needsCookies
	/**
	 * Links `userId` of `model` to `subject` of `method`; a pair taken in
	 * that model is a `UNIQUE_VIOLATION`.
	 */
	linkAccount(
		model: string,
		userId: string,
		method: string,
		subject: string,
	): Promise<void>
	/** The user of `model` `subject` of `method` signs in as, if any. */
	accountOf(
		model: string,
		method: string,
		subject: string,
	): Promise<{ readonly userId: string } | undefined>
	/** The subject `userId` of `model` is known by to `method` (D-117). */
	subjectOf(
		model: string,
		userId: string,
		method: string,
	): Promise<string | undefined>
	/** Unlinks the account of `method` of `userId` of `model` (D-162). */
	unlinkAccount(model: string, userId: string, method: string): Promise<void>
	/** The ids, among `ids`, of the sessions still live, of any model (D-407). */
	liveSessions(ids: readonly string[]): Promise<ReadonlySet<string>>
}

/**
 * What `onSignIn` receives (D-410): the user's `kind` and row, read as
 * Master, a union narrowed on `kind` as the caller is (D-411).
 */
export type SignIn = UserIdentity & {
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
