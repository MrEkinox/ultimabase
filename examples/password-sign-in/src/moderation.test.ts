// Moderation: each sign-in is recorded, and a banned user is refused.
import { testApplication } from '@ultimabase/testing'
import { master, transaction } from 'ultimabase'
import { expect, it } from 'vitest'
import { app } from './app.ts'
import { Ban, SignInRecord } from './moderation.ts'
import { User } from './user.ts'

const running = testApplication(app)
const as = { as: master }

const signIn = async (): Promise<unknown> => {
	const response = await fetch(`${running.url}/graphql`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			query: `mutation ($input: SignInInput!) { signIn(input: $input) { token } }`,
			variables: {
				input: { email: 'ban@example.com', password: 'correct horse' },
			},
		}),
	})
	return response.json()
}

it('records each sign-in, and refuses a banned user', async () => {
	const user = await User.signUp(
		{
			email: 'ban@example.com',
			password: 'correct horse',
			data: { name: 'Ban' },
		},
		as,
	)
	await signIn()
	const anAddress: unknown = expect.any(String)
	const records = { where: { userId: { equals: user.id } } }
	expect(await SignInRecord.findMany(records, as)).toMatchObject([
		{ address: anAddress, method: 'password' },
	])
	//#region ban
	const until = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
	await transaction(async () => {
		await Ban.create({ data: { userId: user.id, until } }, as)
		// Ends the sessions already open; onSignIn refuses the next ones.
		await User.revokeSessions({ id: user.id }, as)
	})
	//#endregion
	expect(await signIn()).toMatchObject({
		errors: [
			{
				message: 'This account is banned.',
				extensions: {
					code: 'ACCOUNT_BANNED',
					details: { until: until.toISOString() },
				},
			},
		],
	})
	expect(await SignInRecord.count(records, as)).toBe(1)
})
