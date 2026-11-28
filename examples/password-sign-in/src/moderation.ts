// Moderation: a banned user cannot sign in again, and every sign-in is
// recorded with its address, as a law can ask a host to keep.
import type { SignIn } from '@ultimabase/auth'
import { defineModel, master, PublicError } from 'ultimabase'

// Keyed by the user's id, without a relation: the rows outlive the account.
export const Ban = defineModel({
	name: 'Ban',
	fields: (f) => ({
		userId: f.string({ unique: true }),
		// Banned for good without an end.
		until: f.dateTime({ optional: true }),
	}),
})

export const SignInRecord = defineModel({
	name: 'SignInRecord',
	fields: (f) => ({
		userId: f.string(),
		address: f.string(),
		method: f.string({ optional: true }),
	}),
})

//#region on-sign-in
// Runs before any session opens, after the password was checked.
export async function onSignIn({ user, client, method }: SignIn) {
	const as = { as: master }
	const ban = await Ban.findUnique({ where: { userId: user.id } }, as)
	if (ban !== null && (ban.until === null || ban.until > new Date())) {
		throw new PublicError('ACCOUNT_BANNED', 'This account is banned.', {
			details: { until: ban.until?.toISOString() ?? null },
		})
	}
	const address = client?.address ?? ''
	await SignInRecord.create({ data: { userId: user.id, address, method } }, as)
}
//#endregion
