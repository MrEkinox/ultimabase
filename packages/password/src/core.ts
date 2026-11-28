// What the functions and the commands share (D-113): signing a user up,
// checking a password, setting one, and the session a success opens.
import { randomUUID } from 'node:crypto'
import type { AuthApi } from '@ultimabase/auth'
import type {
	Client,
	Identity,
	ExposedModel,
	Logger,
	Row,
} from 'ultimabase'
import { master, PublicError, transaction } from 'ultimabase'
import { dummyHash, hashPassword, verifyPassword } from './hash.ts'
import type { SendEmail } from './email-flows.ts'
import { normalized } from './input.ts'
import type { Attempt } from './models.ts'
import type { PasswordHash } from './models.ts'
import { limited } from './models.ts'
import { checkNew } from './new-password.ts'
import type { Tokens } from './tokens.ts'

const M = { as: master }
/** The method `AuthAccount` links a password's email with (D-113). */
export const method = 'password'

/**
 * What each running application's password reads for one user model, by
 * auth's API and the model's name (D-411).
 */
export interface State {
	readonly auth: AuthApi
	/** The user model's name, `'StaffMember'`. */
	readonly name: string
	readonly kind: string
	readonly users: ExposedModel
	/** Its copies of `PasswordHash` and `PasswordToken` (D-411). */
	readonly hashes: typeof PasswordHash
	readonly tokens: Tokens
	/** The fields a sign-up other than Master's takes, `false` when closed. */
	readonly signUp: ReadonlySet<string> | false
	readonly logger: Logger
	/** The sends under way, which stopping waits for (D-117). */
	readonly sending: Set<Promise<void>>
	readonly sendEmail: SendEmail | undefined
	/** Whether a new password is checked against the known breaches (D-209). */
	readonly breached: boolean
}

/** The `passwordSetAt` each `setPassword` wrote, which its commit acts on (D-212). */
const setting = new Set<string>()

/** Whether `setPassword` wrote `at` for `userId` of `model`, told once. */
export const passwordSet = (model: string, userId: string, at: Date): boolean =>
	setting.delete(`${model}:${userId} ${at.getTime()}`)

/** What a sign-in returns: its session, and the user read as itself. */
export interface SignedIn<U = Row> {
	/**
	 * The session's token, there even when the cookie carries it: a mobile
	 * client needs it, and a function cannot tell one client from another
	 * (D-115).
	 */
	readonly token: string
	readonly expiresAt: Date
	readonly user: U | null
}

const invalid = () =>
	new PublicError('INVALID_CREDENTIALS', 'Wrong email or password.')

/** The current password is known to be the user's: no email to name (D-161). */
const wrongPassword = () =>
	new PublicError('INVALID_CREDENTIALS', 'Wrong password.')

/**
 * The attempt a client makes for `subject` of the user model, counted apart
 * from the other models' (D-411); server code is not counted.
 */
export const attemptOf = (
	{ name }: State,
	subject: string,
	client: Client | undefined,
): Attempt =>
	client === undefined
		? undefined
		: { subject: `${name}:${subject}`, address: client.address }

/**
 * Creates the user, its account and its hash in one transaction, as Master:
 * the caller's fields were checked against the list (D-113), the password
 * here (D-209). The email's hook links the account (D-162); `passwordSetAt`
 * is the sign-up's (D-169).
 */
export async function createUser(
	state: State,
	email: string,
	password: string,
	data: object,
	path?: readonly string[],
): Promise<{ readonly user: Row; readonly stamp: string }> {
	await checkNew(state, password, email, path)
	const hash = await hashPassword(password)
	const stamp = randomUUID()
	return transaction(async () => {
		const user = await state.users.queries.create(
			{ data: { ...data, email, passwordSetAt: new Date() } },
			M,
		)
		const owner = { connect: { id: user.id } }
		await state.hashes.create({ data: { user: owner, hash, stamp } }, M)
		return { user, stamp }
	})
}

/** Rehashes the password `stamp` names, unless it was set since. */
async function rehash(
	hashes: State['hashes'],
	stamp: string,
	password: string,
): Promise<void> {
	const hash = await hashPassword(password)
	try {
		await hashes.update({ where: { stamp }, data: { hash } }, M)
	} catch (error) {
		if (!(error instanceof PublicError && error.code === 'NOT_FOUND')) {
			throw error
		}
	}
}

/** No stored password is longer, so a longer one is not hashed. */
const longest = 256

/**
 * The stamp of `userId`'s password when `password` is it, rehashing a stale
 * hash; `undefined` otherwise.
 */
async function matches(
	hashes: State['hashes'],
	userId: string | undefined,
	typed: string,
): Promise<string | undefined> {
	const password = normalized(typed)
	if (password === undefined || Array.from(password).length > longest) {
		return undefined
	}
	const stored =
		userId === undefined
			? null
			: await hashes.findUnique({ where: { user: userId } }, M)
	// An unknown user costs a hash too, so the time tells nothing (D-113).
	const { valid, stale } = await verifyPassword(
		password,
		stored?.hash ?? (await dummyHash()),
	)
	if (stored === null || !valid) return undefined
	if (stale) await rehash(hashes, stored.stamp, password)
	return stored.stamp
}

/** A user whose password checked, and the stamp it checked against. */
export interface Verified {
	readonly userId: string
	readonly stamp: string
}

/** The user `email` and `password` sign in as, counting the attempt. */
export async function verified(
	state: State,
	email: string,
	password: string,
	attempt: Attempt,
): Promise<Verified> {
	return limited(attempt, async () => {
		const account = await state.auth.accountOf(state.name, method, email)
		const stamp = await matches(state.hashes, account?.userId, password)
		if (stamp === undefined || account === undefined) throw invalid()
		return { userId: account.userId, stamp }
	})
}

/** Checks `userId`'s current password, counting the attempt. */
export async function checkCurrent(
	{ hashes }: State,
	userId: string,
	password: string,
	attempt: Attempt,
): Promise<void> {
	await limited(attempt, async () => {
		if ((await matches(hashes, userId, password)) === undefined)
			throw wrongPassword()
	})
}

/** Refuses `password` as `userId`'s new one, given in field `path` (D-209). */
export async function checkNewFor(
	state: State,
	userId: string,
	password: string,
	path?: readonly string[],
): Promise<void> {
	const email = await state.auth.subjectOf(state.name, userId, method)
	await checkNew(state, password, email, path)
}

/**
 * Stores `hash` as `userId`'s, or gives one to an email without (D-162), ends
 * every session of the user, deletes its pending reset and email-change
 * links (D-117, D-212) and sets `passwordSetAt` (D-169); the new stamp.
 */
export async function setPassword(
	state: State,
	userId: string,
	hash: string,
): Promise<string> {
	const { auth, name, hashes } = state
	const stored = await hashes.findUnique({ where: { user: userId } }, M)
	const linked =
		stored !== null || (await auth.subjectOf(name, userId, method)) !== undefined
	if (!linked) {
		throw new PublicError(
			'NOT_FOUND',
			`${name} ${userId} has no password: sign it up with signUp.`,
		)
	}
	const stamp = randomUUID()
	await transaction(async () => {
		const data = { hash, stamp }
		await (stored === null
			? hashes.create(
					{ data: { user: { connect: { id: userId } }, ...data } },
					M,
				)
			: hashes.update({ where: { user: userId }, data }, M))
		// A link asked for with the old password dies with it (D-212).
		const kind = { in: ['reset', 'emailChange'] }
		const user = { is: { id: userId } }
		await state.tokens.deleteMany({ where: { user, kind } }, M)
		await auth.revokeSessions(name, userId)
		// Through the user's queries, so the application's hooks see it; password's
		// own end the sessions again and tell the account once it commits (D-212).
		const passwordSetAt = new Date()
		setting.add(`${name}:${userId} ${passwordSetAt.getTime()}`)
		await state.users.queries.update(
			{ where: { id: userId }, data: { passwordSetAt } },
			M,
		)
	})
	return stamp
}

/** The user as it reads itself, so its own field rules apply (D-113). */
async function asItself(state: State, userId: string): Promise<Row | null> {
	const { queries } = state.users
	// A transport's queries are untyped; this is the user model's row.
	const user: unknown = await queries.findUnique({ where: { id: userId } }, M)
	if (user === null) return null
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the row of the user model of the kind `kind`, as the application registers it (D-411).
	const caller = { kind: state.kind, user } as Identity
	return queries.findUnique({ where: { id: userId } }, { as: caller })
}

/**
 * Opens a session for the user, with its cookie when a client is given. The
 * stamp is read after: a password set since the check ends the user's
 * sessions and fails, an older read means `setPassword` ends this one (D-113).
 */
export async function signedIn(
	state: State,
	{ userId, stamp }: Verified,
	client: Client | undefined,
): Promise<SignedIn> {
	const { auth, name } = state
	const opened = await auth.signIn(name, userId, client, method)
	const { token, expiresAt } = opened
	const stored = await state.hashes.findUnique({ where: { user: userId } }, M)
	if (stored?.stamp !== stamp) {
		await auth.revokeSessions(name, userId)
		throw invalid()
	}
	return { token, expiresAt, user: await asItself(state, userId) }
}
