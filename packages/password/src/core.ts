// What the functions and the commands share (D-113): signing a user up,
// checking a password, setting one, and the session a success opens.
import { randomUUID } from 'node:crypto'
import type { AuthApi } from '@ultimabase/auth'
import type {
	Client,
	Identity,
	ExposedModel,
	Logger,
	Register,
	Row,
	UserOf,
} from 'ultimabase'
import { master, PublicError, transaction } from 'ultimabase'
import { dummyHash, hashPassword, verifyPassword } from './hash.ts'
import type { SendEmail } from './email-flows.ts'
import { normalized } from './input.ts'
import type { Attempt } from './models.ts'
import { limited, PasswordHash } from './models.ts'
import { checkNew } from './new-password.ts'
import type { EmailKind } from './tokens.ts'
import { PasswordToken } from './tokens.ts'

const M = { as: master }
/** The method `AuthAccount` links a password's email with (D-113). */
export const method = 'password'

/** What each running application's password reads, by auth's API. */
export interface State {
	readonly auth: AuthApi
	readonly users: ExposedModel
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

/** Whether `setPassword` wrote `at` for `userId`, told once. */
export const passwordSet = (userId: string, at: Date): boolean =>
	setting.delete(`${userId} ${at.getTime()}`)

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

/** The attempt a client makes for `subject`; server code is not counted. */
export const attemptOf = (
	subject: string,
	client: Client | undefined,
): Attempt =>
	client === undefined ? undefined : { subject, address: client.address }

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
		await PasswordHash.create({ data: { user: owner, hash, stamp } }, M)
		return { user, stamp }
	})
}

/** Replaces the password `stamp` names; `false` when it was set since. */
async function replaced(
	stamp: string,
	data: { readonly hash: string; readonly stamp?: string },
): Promise<boolean> {
	try {
		await PasswordHash.update({ where: { stamp }, data }, M)
		return true
	} catch (error) {
		if (error instanceof PublicError && error.code === 'NOT_FOUND') return false
		throw error
	}
}

/** No stored password is longer, so a longer one is not hashed. */
const longest = 256

/**
 * The stamp of `userId`'s password when `password` is it, rehashing a stale
 * hash; `undefined` otherwise.
 */
async function matches(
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
			: await PasswordHash.findUnique({ where: { user: userId } }, M)
	// An unknown user costs a hash too, so the time tells nothing (D-113).
	const { valid, stale } = await verifyPassword(
		password,
		stored?.hash ?? (await dummyHash()),
	)
	if (stored === null || !valid) return undefined
	if (stale)
		await replaced(stored.stamp, { hash: await hashPassword(password) })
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
		const account = await state.auth.accountOf(method, email)
		const stamp = await matches(account?.userId, password)
		if (stamp === undefined || account === undefined) throw invalid()
		return { userId: account.userId, stamp }
	})
}

/** The stamp of `userId`'s current password, checked, counting the attempt. */
export async function checkCurrent(
	userId: string,
	password: string,
	attempt: Attempt,
): Promise<string> {
	return limited(attempt, async () => {
		const stamp = await matches(userId, password)
		if (stamp === undefined) throw wrongPassword()
		return stamp
	})
}

/**
 * Refuses an email-change link asked for with the password `stamp` names,
 * and deletes it, when another was set since (D-483).
 */
export async function stillCurrent(
	userId: string,
	stamp: string,
): Promise<void> {
	const stored = await PasswordHash.findUnique({ where: { user: userId } }, M)
	if (stored?.stamp === stamp) return
	await endLinks(userId, ['emailChange'])
	throw wrongPassword()
}

/** Deletes `userId`'s pending links of `kinds`. */
export async function endLinks(
	userId: string,
	kinds: EmailKind[],
): Promise<void> {
	const user = { is: { id: userId } }
	await PasswordToken.deleteMany({ where: { user, kind: { in: kinds } } }, M)
}

/** Refuses `password` as `userId`'s new one, given in field `path` (D-209). */
export async function checkNewFor(
	state: State,
	userId: string,
	password: string,
	path?: readonly string[],
): Promise<void> {
	const email = await state.auth.subjectOf(userId, method)
	await checkNew(state, password, email, path)
}

/**
 * Stores `hash` as `userId`'s, or gives one to an email without (D-162), ends
 * every session of the user, deletes its pending reset and email-change
 * links (D-117, D-212) and sets `passwordSetAt` (D-169); the new stamp.
 * With `current`, only while it still is the password's stamp (D-483).
 */
export async function setPassword(
	state: State,
	userId: string,
	hash: string,
	current?: string,
): Promise<string> {
	const stored = await PasswordHash.findUnique({ where: { user: userId } }, M)
	const linked =
		stored !== null ||
		(await state.auth.subjectOf(userId, method)) !== undefined
	if (!linked) {
		const known = await state.users.queries.count({ where: { id: userId } }, M)
		if (known === 0) {
			throw new PublicError('NOT_FOUND', `User ${userId} does not exist.`)
		}
		throw new PublicError(
			'NOT_FOUND',
			`User ${userId} has no password: sign it up with signUp.`,
		)
	}
	const stamp = randomUUID()
	await transaction(async () => {
		const data = { hash, stamp }
		if (current !== undefined) {
			if (!(await replaced(current, data))) throw wrongPassword()
		} else if (stored === null) {
			const user = { connect: { id: userId } }
			await PasswordHash.create({ data: { user, ...data } }, M)
		} else {
			await PasswordHash.update({ where: { user: userId }, data }, M)
		}
		// A link asked for with the old password dies with it (D-212).
		await endLinks(userId, ['reset', 'emailChange'])
		await state.auth.revokeSessions(userId)
		// Through the user's queries, so the application's hooks see it; password's
		// own end the sessions again and tell the account once it commits (D-212).
		const passwordSetAt = new Date()
		setting.add(`${userId} ${passwordSetAt.getTime()}`)
		await state.users.queries.update(
			{ where: { id: userId }, data: { passwordSetAt } },
			M,
		)
	})
	return stamp
}

/**
 * `userId`'s row, read as Master; `null` for a user deleted since. A default
 * virtual is left out, as in `caller.user`, whose type has none (D-357).
 */
export async function userRow(
	{ users }: State,
	userId: string,
): Promise<UserOf<Register> | null> {
	const defaults = users.virtuals.filter((virtual) => virtual.default)
	const omit = Object.fromEntries(defaults.map(({ name }) => [name, true]))
	// A transport's queries are untyped; this is the user model's row.
	const row: unknown = await users.queries.findUnique(
		{ where: { id: userId }, omit },
		M,
	)
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the user model is the one the application registers (D-62, D-80).
	return row as UserOf<Register> | null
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
	const { token, expiresAt } = await state.auth.signIn(userId, client, method)
	const [stored, row] = await Promise.all([
		PasswordHash.findUnique({ where: { user: userId } }, M),
		userRow(state, userId),
	])
	if (stored?.stamp !== stamp) {
		await state.auth.revokeSessions(userId)
		throw invalid()
	}
	if (row === null) return { token, expiresAt, user: null }
	// Read as itself, so its own field rules apply (D-113).
	const as: Identity = { kind: 'user', user: row }
	const where = { id: userId }
	const user = await state.users.queries.findUnique({ where }, { as })
	return { token, expiresAt, user }
}
