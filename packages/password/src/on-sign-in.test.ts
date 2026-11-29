// password's sign-ins through auth's `onSignIn` (D-410): each passes the
// method, and a refusal comes after the password, sets no cookie and is not
// counted.
import { afterEach, describe, expect, it } from 'vitest'
import type { SignIn } from '@ultimabase/auth'
import { memory, PublicError } from 'ultimabase'
import {
	bearer,
	changeQuery,
	graphqlOf,
	M,
	signInQuery,
	signUpQuery,
	started,
	tokenOf,
	User,
} from './test/app.ts'

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
	await stop?.()
	stop = undefined
})

/** The emails the server sent. */
const sent: string[] = []

async function server(onSignIn: (signIn: SignIn) => Promise<void>) {
	sent.length = 0
	const options = {
		signUp: ['name', 'born', 'tags'],
		sendEmail: async ({ to }: { readonly to: string }) => {
			sent.push(to)
		},
	} as const
	const running = await started(options, memory(), false, { onSignIn })
	stop = async () => running.app.stop()
	return running
}

const ada = { email: 'ada@example.com', password: 'correct horse' }
const until = '2026-12-01T00:00:00.000Z'

describe('onSignIn with password', () => {
	it('gets the method of a sign-up, a sign-in, a password change and the command', async () => {
		const seen: SignIn[] = []
		const { url } = await server(async (signing) => {
			seen.push(signing)
		})
		const input = { ...ada, name: 'Ada' }
		const up = await graphqlOf(url, signUpQuery, { input })
		const token = tokenOf(up.body, 'signUp')
		await graphqlOf(url, signInQuery, { input: ada })
		const change = {
			currentPassword: ada.password,
			newPassword: 'battery staple',
		}
		await graphqlOf(url, changeQuery, { input: change }, bearer(token))
		await User.signIn({ ...ada, password: change.newPassword })
		const address: unknown = expect.stringMatching(
			/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/,
		)
		const client = { address }
		const user = { name: 'Ada' }
		expect(seen).toMatchObject([
			{ user, client, method: 'password' },
			{ user, client, method: 'password' },
			{ user, client, method: 'password' },
			{ user, client: undefined, method: 'password' },
		])
	})

	it('refuses the right password with its code, never a wrong one, and counts no attempt', async () => {
		const { url } = await server(async ({ user }) => {
			if (Reflect.get(user, 'name') !== 'Ada') return
			throw new PublicError('ACCOUNT_SUSPENDED', 'This account is suspended.', {
				details: { until },
			})
		})
		await User.signUp({ ...ada, data: { name: 'Ada' } })
		const suspended = {
			message: 'This account is suspended.',
			extensions: { code: 'ACCOUNT_SUSPENDED', details: { until } },
		}
		// More than the ten failures an address is allowed on an account.
		for (let attempt = 0; attempt < 12; attempt += 1) {
			const refused = await graphqlOf(url, signInQuery, { input: ada })
			expect(refused.body).toMatchObject({ errors: [suspended] })
			expect(refused.setCookie).toStrictEqual([])
		}
		const wrong = { ...ada, password: 'wrong password' }
		expect(
			(await graphqlOf(url, signInQuery, { input: wrong })).body,
		).toMatchObject({
			errors: [{ extensions: { code: 'INVALID_CREDENTIALS' } }],
		})
	})

	it('leaves no user and sends no email when it refuses a sign-up', async () => {
		const { url } = await server(async () => {
			throw new PublicError('CLOSED', 'Sign-ups are closed.')
		})
		const input = { ...ada, name: 'Ada' }
		for (let attempt = 0; attempt < 2; attempt += 1) {
			const refused = await graphqlOf(url, signUpQuery, { input })
			expect(refused.body).toMatchObject({
				errors: [{ extensions: { code: 'CLOSED' } }],
			})
		}
		expect(await User.findMany({}, M)).toStrictEqual([])
		expect(sent).toStrictEqual([])
	})
})
