// password's emails (D-117): the tokens their links carry, used once, and
// the emails each account receives within one hour.
import { createHash, randomBytes } from 'node:crypto'
import type {
	Field,
	ModelOf,
	One,
	Register,
	ScalarOptions,
	UserOf,
} from 'ultimabase'
import { AppUser, defineModel, master, PublicError } from 'ultimabase'
import { hour, hourly } from './models.ts'

const M = { as: master }
/** The emails an account receives within one hour, of either kind. */
const emails = 3

/** What an email's token lets its holder do. */
export type EmailKind = 'reset' | 'verify' | 'emailChange'

/**
 * What `sendEmail` receives: the application writes the text and the link.
 * `'emailChanged'` tells the old address its email changed (D-162),
 * `'passwordChanged'` the account its password changed (D-169). `user` is
 * the user's row read as Master, every field there, as `caller.user` (D-357).
 */
export type Email =
	| {
			readonly kind: EmailKind
			/** The address the link goes to, normalized. */
			readonly to: string
			/** What the link carries, for the function its kind names. */
			readonly token: string
			readonly user: UserOf<Register>
	  }
	| {
			readonly kind: 'emailChanged'
			/** The old address. */
			readonly to: string
			readonly newEmail: string
			readonly user: UserOf<Register>
	  }
	| {
			readonly kind: 'passwordChanged'
			/** The account's email. */
			readonly to: string
			readonly user: UserOf<Register>
	  }

type Without<E> = E extends unknown ? Omit<E, 'user'> : never
/** An email before its user's row is read. */
export type Unsent = Without<Email>

const lifetimes: Readonly<Record<EmailKind, number>> = {
	reset: hour,
	verify: 24 * hour,
	emailChange: hour,
}

type TokenFields = {
	readonly user: One<() => typeof AppUser, { readonly onDelete: 'cascade' }>
	readonly kind: Field<string, ScalarOptions<string>>
	/** The token's SHA-256: a leaked database gives no working link. */
	readonly hash: Field<string, { readonly unique: true }>
	readonly expiresAt: Field<Date, ScalarOptions<Date>>
	/** The address the email went to (D-162). */
	readonly email: Field<string | null, { readonly optional: true }>
}

/**
 * An email's token, which goes with its user (D-333): a template, copied for
 * each user model, `StaffMemberPasswordToken` (D-411).
 */
export const PasswordToken: ModelOf<'PasswordToken', TokenFields, []> =
	defineModel({
		name: 'PasswordToken',
		fields: (f) => ({
			user: f.one(() => AppUser, { onDelete: 'cascade' }),
			kind: f.string(),
			hash: f.string({ unique: true }),
			expiresAt: f.dateTime(),
			email: f.string({ optional: true }),
		}),
		// One pending token of each kind per user: requests at once cannot keep two.
		indexes: [
			{ fields: ['user', 'kind'], unique: true },
			{ fields: ['expiresAt'] },
		],
	})

const hashOf = (token: string): string =>
	createHash('sha256').update(token).digest('base64url')

/** The tokens of one user model: its copy of `PasswordToken` (D-411). */
export type Tokens = typeof PasswordToken

/** A new token of `kind` for `userId`, sent to `email`; it replaces the older one, even one issued at once. */
export async function issueToken(
	tokens: Tokens,
	userId: string,
	kind: EmailKind,
	email: string,
): Promise<string> {
	const now = Date.now()
	await tokens.deleteMany(
		{ where: { expiresAt: { lte: new Date(now) } } },
		M,
	)
	const expiresAt = new Date(now + lifetimes[kind])
	for (;;) {
		await tokens.deleteMany(
			{ where: { user: { is: { id: userId } }, kind } },
			M,
		)
		const token = randomBytes(32).toString('base64url')
		const user = { connect: { id: userId } }
		try {
			await tokens.create(
				{ data: { user, kind, hash: hashOf(token), expiresAt, email } },
				M,
			)
			return token
		} catch (error) {
			// Another request issued one meanwhile: this newer one replaces it.
			if (!(
				error instanceof PublicError && error.code === 'UNIQUE_VIOLATION'
			)) {
				throw error
			}
		}
	}
}

export const invalidLink = (): PublicError =>
	new PublicError('INVALID_CREDENTIALS', 'This link is invalid or has expired.')

/**
 * The user a token of `kind` was issued to, and the address it was sent to;
 * a wrong, used or expired one fails. `accept` may refuse a valid one before
 * it is used, which keeps it.
 */
export async function redeemToken(
	tokens: Tokens,
	token: string,
	kind: EmailKind,
	accept?: (userId: string) => Promise<void>,
): Promise<{ readonly userId: string; readonly email: string | null }> {
	const hash = hashOf(token)
	const stored = await tokens.findUnique(
		{ where: { hash }, include: { user: { select: { id: true } } } },
		M,
	)
	// A user in the trash has its links back once restored (D-333).
	if (stored?.kind !== kind || stored.user === null) throw invalidLink()
	const userId = stored.user.id
	if (stored.expiresAt.getTime() > Date.now()) await accept?.(userId)
	// One delete wins, so a token used twice at once works once.
	const { count } = await tokens.deleteMany({ where: { hash } }, M)
	if (count === 0 || stored.expiresAt.getTime() <= Date.now()) {
		throw invalidLink()
	}
	return { userId, email: stored.email }
}

/**
 * Counts an email to the user `subject`, `StaffMember:<id>` (D-411); past
 * three within one hour, the refusal instead, and the email is not counted.
 */
export const emailLimited = async (
	subject: string,
): Promise<PublicError | undefined> => hourly('email', subject, emails)
