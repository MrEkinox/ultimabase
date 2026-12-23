// password on PostgreSQL (D-110, D-113, D-117): sign-up's transaction, the
// sign-in limit's dates compared by the database, the hash a deleted user
// leaves, a reset's token and hourly counts, and requests that race.
import { expect, it, vi } from 'vitest'
import type { Email } from './index.ts'
import { PublicError, transaction } from 'ultimabase'
import {
	hourly,
	limited,
	PasswordAttempt,
	PasswordHash,
	PasswordRequest,
} from './models.ts'
import {
	bearer,
	graphqlOf,
	M,
	signInQuery,
	signUpQuery,
	started,
	User,
	tokenIn,
	rowOf,
} from './test/app.ts'
import { database, urls } from './test/postgres.ts'
import { PasswordToken } from './tokens.ts'

const ada = { email: 'ada@example.com', password: 'correct horse' }
const failed = (body: unknown): unknown =>
	JSON.stringify(body).includes('INVALID_CREDENTIALS')
// Each check runs while the others are counted, as a hash would.
const mistyped = async () => {
	await new Promise((resolve) => setTimeout(resolve, 50))
	throw new PublicError('INVALID_CREDENTIALS', 'Wrong password.')
}

for (const url of urls) {
	it(`signs up, limits and signs in on ${new URL(url).host}`, async () => {
		const running = await started(undefined, database(url))
		try {
			const signUp = { input: { ...ada, name: 'Ada' } }
			expect((await graphqlOf(running.url, signUpQuery, signUp)).status).toBe(
				200,
			)
			// A taken email rolls the user back.
			const again = await graphqlOf(running.url, signUpQuery, signUp)
			expect(JSON.stringify(again.body)).toContain('UNIQUE_VIOLATION')
			expect(await User.count({}, M)).toBe(1)

			const now = Date.now()
			vi.spyOn(Date, 'now').mockReturnValue(now)
			const wrong = { input: { ...ada, password: 'wrong password' } }
			for (let failure = 0; failure < 10; failure += 1) {
				const refused = await graphqlOf(running.url, signInQuery, wrong)
				expect(failed(refused.body)).toBe(true)
			}
			const blocked = await graphqlOf(running.url, signInQuery, { input: ada })
			expect(JSON.stringify(blocked.body)).toContain('"retryAfter":900')
			vi.spyOn(Date, 'now').mockReturnValue(now + 15 * 60 * 1000)
			const signed = await graphqlOf(running.url, signInQuery, { input: ada })
			expect(JSON.stringify(signed.body)).toContain('"name":"Ada"')
			expect(await PasswordAttempt.count({}, M)).toBe(0)

			await User.deleteMany({ where: {} }, M)
			expect(await PasswordHash.count({}, M)).toBe(0)
		} finally {
			vi.restoreAllMocks()
			await running.app.stop()
		}
	})

	it(`counts the failures of a serializable transaction that rolls back on ${new URL(url).host}`, async () => {
		const running = await started(undefined, database(url))
		try {
			const { id } = await User.signUp({ ...ada, data: { name: 'Ada' } })
			const codes: unknown[] = []
			const rolledBack = transaction(
				async () => {
					// It sees nothing committed after this read.
					await User.count({}, M)
					for (let tried = 0; tried < 11; tried += 1) {
						await User.checkPassword(
							{ id, password: 'wrong password' },
							M,
						).catch((error: unknown) =>
							codes.push(Reflect.get(Object(error), 'code')),
						)
					}
					throw new Error('A later step failed.')
				},
				{ isolation: 'serializable' },
			)
			await expect(rolledBack).rejects.toThrow('A later step failed.')
			expect(codes.slice(9)).toEqual([
				'INVALID_CREDENTIALS',
				'TOO_MANY_ATTEMPTS',
			])
			expect(await PasswordAttempt.count({}, M)).toBe(10)
		} finally {
			await running.app.stop()
		}
	})

	it(`resets a password on ${new URL(url).host}`, async () => {
		const outbox: Email[] = []
		const sendEmail = async (email: Email) => {
			outbox.push(email)
		}
		const running = await started(
			{ signUp: ['name'], sendEmail },
			database(url),
		)
		try {
			const signUp = { input: { ...ada, name: 'Ada' } }
			await graphqlOf(running.url, signUpQuery, signUp)
			const now = Date.now()
			vi.spyOn(Date, 'now').mockReturnValue(now)
			const request = async () =>
				graphqlOf(
					running.url,
					'mutation ($input: RequestPasswordResetInput!) { requestPasswordReset(input: $input) }',
					{ input: { email: ada.email } },
				)
			// Each email goes before the next request: requests at once replace
			// each other's token in any order, and the last email held a gone one.
			for (const sent of [2, 3, 4, 4]) {
				await request()
				await vi.waitFor(() => {
					expect(outbox).toHaveLength(sent)
				})
			}
			await vi.waitFor(async () => {
				expect(outbox).toHaveLength(4)
				expect(
					await PasswordRequest.count({ where: { kind: 'email' } }, M),
				).toBe(1)
			})
			// Sign-up's verification email is not one of the three (D-502).
			expect(await PasswordToken.count({}, M)).toBe(2)
			const reset = async (token: string) =>
				graphqlOf(
					running.url,
					'mutation ($input: ResetPasswordInput!) { resetPassword(input: $input) }',
					{ input: { token, password: 'new secret!' } },
				)
			// The token's expiry is compared once read.
			vi.spyOn(Date, 'now').mockReturnValue(now + 60 * 60 * 1000 - 1)
			const token = tokenIn(outbox.findLast(({ kind }) => kind === 'reset'))
			expect((await reset(token)).body).toEqual({
				data: { resetPassword: true },
			})
			expect(failed((await reset(token)).body)).toBe(true)
			const input = { input: { ...ada, password: 'new secret!' } }
			const signed = await graphqlOf(running.url, signInQuery, input)
			expect(JSON.stringify(signed.body)).toContain('"name":"Ada"')
			const user = await User.findFirst({}, M)
			expect(user?.emailVerified).toBe(true)
			// The account is told once the reset commits, past the three.
			await vi.waitFor(() => {
				expect(outbox.at(-1)).toEqual({
					kind: 'passwordChanged',
					to: ada.email,
					user: rowOf(user?.id),
				})
			})
			// Past one hour, the counts are purged and another email goes.
			vi.spyOn(Date, 'now').mockReturnValue(now + 60 * 60 * 1000)
			await request()
			await vi.waitFor(() => {
				expect(outbox).toHaveLength(6)
			})
			const where = { subject: user?.id ?? '' }
			expect(await PasswordRequest.count({ where }, M)).toBe(1)
		} finally {
			vi.restoreAllMocks()
			await running.app.stop()
		}
	})

	it(`ends a sign-in that raced setPassword in a transaction on ${new URL(url).host}`, async () => {
		const running = await started(undefined, database(url))
		try {
			const user = await User.signUp({ ...ada, data: { name: 'Ada' } })
			const { promise: inside, resolve: reached } =
				Promise.withResolvers<void>()
			const { promise: gate, resolve: release } = Promise.withResolvers<void>()
			const outer = transaction(async () => {
				await User.setPassword({ id: user.id, password: 'new secret!' }, M)
				reached()
				await gate
			})
			await inside
			// The old password still holds until the application's commit.
			const opened = await User.signIn(ada)
			release()
			await outer
			const viewer = await graphqlOf(
				running.url,
				'{ viewer { id } }',
				{},
				bearer(opened.token),
			)
			expect(viewer.body).toMatchObject({ code: 'UNAUTHENTICATED' })
		} finally {
			await running.app.stop()
		}
	})

	it(`lets no more than ten failed sign-ins through at once on ${new URL(url).host}`, async () => {
		const running = await started(undefined, database(url))
		try {
			const attempt = { subject: 'ada', address: '192.0.2.1' }
			const outcomes = await Promise.all(
				Array.from({ length: 30 }, async () =>
					limited(attempt, mistyped).catch((error: unknown) =>
						error instanceof PublicError ? error.code : error,
					),
				),
			)
			const checked = outcomes.filter((code) => code === 'INVALID_CREDENTIALS')
			expect(checked.length).toBeLessThanOrEqual(10)
			expect(await PasswordAttempt.count({}, M)).toBe(checked.length)
		} finally {
			await running.app.stop()
		}
	})

	it(`lets no more than three emails through at once on ${new URL(url).host}`, async () => {
		const running = await started(undefined, database(url))
		try {
			const asked = Array.from({ length: 10 }, async () =>
				hourly('email', 'ada', 3),
			)
			const allowed = (await Promise.all(asked)).filter((refused) => !refused)
			expect(allowed.length).toBeLessThanOrEqual(3)
			const where = { kind: 'email', subject: 'ada' }
			expect(await PasswordRequest.count({ where }, M)).toBe(allowed.length)
		} finally {
			await running.app.stop()
		}
	})
}
