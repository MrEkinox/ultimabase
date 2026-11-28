// Sessions (D-112): an opaque token, of which the database keeps only the
// SHA-256 digest, ending a lifetime after its last use and at the longest
// after its sign-in (D-115), both the application's (D-165). Each user model
// has its sessions, in its copy of `AuthSession` (D-411); a token names no
// model, so a request's is looked for in each.
import { createHash, randomBytes } from 'node:crypto'
import type { Field, ModelOf, One, ScalarOptions } from 'ultimabase'
import {
	AppUser,
	copyOf,
	defineModel,
	master,
	PublicError,
	Refused,
} from 'ultimabase'
import { droppedToken, droppedUser } from './cache.ts'

const M = { as: master }
const day = 24 * 60 * 60 * 1000

/** How long sessions last, in milliseconds (D-165). */
export interface Durations {
	/** After the last use; a session used with less than half left is renewed. */
	readonly lifetime: number
	/** After the sign-in, which no renewal goes past (D-115). */
	readonly longest: number
}

const positive = (value: number): boolean => Number.isFinite(value) && value > 0

/** `authPlugin`'s `sessions`, checked, with 30 and 365 days by default. */
export function durationsOf(sessions: Partial<Durations> = {}): Durations {
	const { lifetime = 30 * day, longest = 365 * day } = sessions
	if (!positive(lifetime) || !positive(longest)) {
		throw new Refused(
			'authPlugin() sessions: lifetime and longest are positive numbers of milliseconds.',
		)
	}
	if (lifetime > longest) {
		throw new Refused('authPlugin() sessions: lifetime is longer than longest.')
	}
	return { lifetime, longest }
}

type SessionFields = {
	readonly tokenHash: Field<string, { readonly unique: true }>
	readonly user: One<() => typeof AppUser, { readonly onDelete: 'cascade' }>
	readonly expiresAt: Field<Date, ScalarOptions<Date>>
}

/** auth's own model (D-110), copied for each user model (D-333, D-411). */
export const AuthSession: ModelOf<'AuthSession', SessionFields, []> =
	defineModel({
		name: 'AuthSession',
		fields: (f) => ({
			tokenHash: f.string({ unique: true }),
			user: f.one(() => AppUser, { onDelete: 'cascade' }),
			expiresAt: f.dateTime(),
		}),
		indexes: [{ fields: ['user'] }, { fields: ['expiresAt'] }],
	})

const digest = (token: string): string =>
	createHash('sha256').update(token).digest('base64url')

/** A token shown once, and the session it opens. */
export interface Opened {
	readonly token: string
	readonly expiresAt: Date
}

/** The sessions of the user model `model` (D-411). */
const sessions = (model: string): typeof AuthSession =>
	copyOf(AuthSession, model)

/**
 * Opens a session for `userId` of `model`, ending every expired one of that
 * model (D-115).
 */
export async function openSession(
	model: string,
	userId: string,
	{ lifetime }: Durations,
): Promise<Opened> {
	const now = Date.now()
	const Session = sessions(model)
	await Session.deleteMany({ where: { expiresAt: { lte: new Date(now) } } }, M)
	const token = randomBytes(32).toString('base64url')
	const expiresAt = new Date(now + lifetime)
	await Session.create(
		{
			data: {
				tokenHash: digest(token),
				user: { connect: { id: userId } },
				expiresAt,
			},
		},
		M,
	)
	return { token, expiresAt }
}

/** A session as a request finds it. */
export interface Found {
	readonly id: string
	/** Its user model's name. */
	readonly model: string
	readonly userId: string
	readonly expiresAt: Date
	/** When it is next renewed, or else ends (D-332). */
	readonly renewAt: number
}

/** The session of `tokenHash` among the user models', and its model. */
async function stored(models: readonly string[], tokenHash: string) {
	const rows = await Promise.all(
		models.map(async (model) => {
			const row = await sessions(model).findUnique(
				{ where: { tokenHash }, include: { user: { select: { id: true } } } },
				M,
			)
			return row === null ? [] : [{ model, row }]
		}),
	)
	return rows.flat()[0]
}

/**
 * The session `token` opened, in the user models `models`, renewed when it
 * has less than half its lifetime left, up to the longest after its sign-in;
 * `undefined` for an unknown one, or an expired one, deleted.
 */
export async function sessionOf(
	token: string,
	models: readonly string[],
	{ lifetime, longest }: Durations,
): Promise<Found | undefined> {
	const tokenHash = digest(token)
	const found = await stored(models, tokenHash)
	// A user in the trash has its sessions back once restored (D-333).
	if (found === undefined || found.row.user === null) return undefined
	const { model, row: session } = found
	const Session = sessions(model)
	const userId = found.row.user.id
	const now = Date.now()
	const left = session.expiresAt.getTime() - now
	if (left <= 0) {
		await Session.deleteMany({ where: { tokenHash } }, M)
		return undefined
	}
	const last = session.createdAt.getTime() + longest
	const renewed = (expiresAt: Date): Found => ({
		id: session.id,
		model,
		userId,
		expiresAt,
		// Renewed with less than half its lifetime left, unless at its longest.
		renewAt:
			last > expiresAt.getTime()
				? expiresAt.getTime() - lifetime / 2
				: expiresAt.getTime(),
	})
	const end = Math.min(now + lifetime, last)
	if (left < lifetime / 2 && end > session.expiresAt.getTime()) {
		try {
			await Session.update(
				{ where: { tokenHash }, data: { expiresAt: new Date(end) } },
				M,
			)
		} catch (error) {
			// Signed out between the read and the renewal: the session ended.
			if (error instanceof PublicError && error.code === 'NOT_FOUND') {
				return undefined
			}
			throw error
		}
		return renewed(new Date(end))
	}
	return renewed(session.expiresAt)
}

/**
 * The ids, among `ids`, of the sessions of the user models `models` that
 * exist, have not expired and whose user is not in the trash (D-407).
 */
export async function liveSessions(
	models: readonly string[],
	ids: readonly string[],
): Promise<ReadonlySet<string>> {
	if (ids.length === 0) return new Set()
	const where = {
		id: { in: [...ids] },
		expiresAt: { gt: new Date(Date.now()) },
	}
	const rows = await Promise.all(
		models.map(async (model) =>
			sessions(model).findMany(
				{ where, select: { id: true, user: { select: { id: true } } } },
				M,
			),
		),
	)
	// A user in the trash has its sessions back once restored (D-333).
	const held = rows.flat().filter(({ user }) => user !== null)
	return new Set(held.map(({ id }) => id))
}

/** Ends the session `token` opened, if any, in the user models `models`. */
export async function closeSession(
	models: readonly string[],
	token: string,
): Promise<void> {
	const where = { tokenHash: digest(token) }
	for (const model of models) await sessions(model).deleteMany({ where }, M)
	// This process sees it at once; the others, when the feed tells them.
	droppedToken(token)
}

/** Ends every session of the user `userId` of `model`. */
export async function revokeSessions(
	model: string,
	userId: string,
): Promise<void> {
	await sessions(model).deleteMany(
		{ where: { user: { is: { id: userId } } } },
		M,
	)
	droppedUser(model, userId)
}
