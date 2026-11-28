// The user's `email` (D-162): the password account's subject, which
// password's hooks keep in step with the field, whichever path writes it.
import type { Caller } from 'ultimabase'
import { isMaster, master, PublicError, viewerOf } from 'ultimabase'
import type { State } from './core.ts'
import { method, passwordSet } from './core.ts'
import { deliver, later } from './email-flows.ts'
import { emailOf, valid } from './input.ts'

const M = { as: master }

type Emailed = { readonly id: string; readonly email: string | null }
type Draft = {
	email?: string | null | undefined
	emailVerified?: boolean | undefined
}

/** Only the user itself, a user of the record's model (D-411), and Master read the email. */
export const readsEmail = (facts: {
	readonly caller: Caller
	readonly record: { readonly id: string }
}): boolean => isMaster(facts.caller) || viewerOf(facts) === facts.record.id

/** Normalizes a created user's email, as at sign-up. */
export function creating(data: Draft): void {
	if (typeof data.email === 'string') {
		data.email = valid(emailOf, data.email, 'email')
	}
}

/** Links the created user's email as its password account. */
export async function created(state: State, record: Emailed): Promise<void> {
	if (record.email === null) return
	await state.auth.linkAccount(state.name, record.id, method, record.email)
}

/**
 * Normalizes an updated email, refuses `null` while the account is linked,
 * and unverifies another email unless the write verifies it.
 */
export async function updating(
	state: State,
	record: Emailed,
	data: Draft,
): Promise<void> {
	if (data.email === undefined) return
	const subject = await state.auth.subjectOf(state.name, record.id, method)
	if (data.email === null) {
		if (subject === undefined) return
		const message = 'A password account keeps its email.'
		throw new PublicError('VALIDATION_FAILED', `email: ${message}`, {
			details: { issues: [{ path: ['email'], message }] },
		})
	}
	data.email = valid(emailOf, data.email, 'email')
	if (data.email !== subject) data.emailVerified ??= false
}

/**
 * Moves the password account to the new email, in the write's transaction,
 * and deletes the links the old one received.
 */
export async function updated(
	state: State,
	record: Emailed,
	previous: Emailed,
): Promise<void> {
	if (record.email === null || record.email === previous.email) return
	const { auth, name } = state
	const subject = await auth.subjectOf(name, record.id, method)
	// Filling the field from the account changes nothing else.
	if (subject === record.email) return
	if (subject !== undefined) await auth.unlinkAccount(name, record.id, method)
	await auth.linkAccount(name, record.id, method, record.email)
	const user = { is: { id: record.id } }
	const where = { user, kind: { in: ['reset', 'verify'] } }
	await state.tokens.deleteMany({ where }, M)
}

/**
 * Once the write commits, ends the sessions of a password `setPassword` set
 * (D-212) and, when `sendEmail` exists, tells the account (D-169) and the old
 * address its new email (D-162).
 */
export async function committed(
	state: State,
	record: Emailed & { readonly passwordSetAt: Date | null },
	previous: Emailed,
): Promise<void> {
	const { sendEmail, auth, name } = state
	const { id: userId, passwordSetAt } = record
	const set = passwordSetAt !== null && passwordSet(name, userId, passwordSetAt)
	// Again once the new stamp is visible, in any transaction (see `signedIn`).
	if (set) await auth.revokeSessions(name, userId)
	if (sendEmail === undefined) return
	if (set) {
		later(state, async () => {
			// A user stored before D-162 reads no email: its account has it.
			const to = await auth.subjectOf(name, userId, method)
			if (to === undefined) return
			await deliver(state, sendEmail, userId, { kind: 'passwordChanged', to })
		})
	}
	const [from, to] = [previous.email, record.email]
	if (from === null || to === null || from === to) return
	later(state, async () => {
		const email = { kind: 'emailChanged', to: from, newEmail: to } as const
		await deliver(state, sendEmail, userId, email)
	})
}
