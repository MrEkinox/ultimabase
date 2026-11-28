// password with two user models (D-411): each model signs in, resets and
// verifies its own accounts, one email may be an account in each with its
// own password, and the limits count each model's attempts apart.
import type { Client } from 'ultimabase'
import { afterEach, describe, expect, it } from 'vitest'
import type { Email } from './index.ts'
import {
	bearer,
	graphqlOf,
	M,
	StaffMember,
	started,
	tokenIn,
	tokenOf,
	User,
} from './test/app.ts'

const outbox: Email[] = []
const sendEmail = async (email: Email) => {
	outbox.push(email)
}

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
	await stop?.()
	stop = undefined
	outbox.length = 0
})

const email = 'same@example.com'
const member = { email, password: 'member horse' }
const staff = { email, password: 'staff battery' }

/** Ada a member and a staff member under one email, each with a password. */
async function server() {
	const running = await started(
		{ signUp: ['name'], sendEmail },
		undefined,
		false,
		{},
		true,
	)
	stop = async () => running.app.stop()
	const user = await User.signUp({ ...member, data: { name: 'Ada' } })
	const sam = await StaffMember.signUp({ ...staff, data: {} }, M)
	return { url: running.url, user, sam }
}

/** `op` of the kind `kind`, as GraphQL names it: `staffSignIn`. */
const named = (kind: string, op: string) =>
	`${kind}${op[0]?.toUpperCase()}${op.slice(1)}`
const input = (kind: string, op: string) =>
	`${kind[0]?.toUpperCase()}${kind.slice(1)}${op[0]?.toUpperCase()}${op.slice(1)}Input`

async function call(
	url: string,
	kind: string,
	op: string,
	variables: object,
	selection = '',
	headers: Record<string, string> = {},
) {
	const field = named(kind, op)
	const query = `mutation ($input: ${input(kind, op)}!) { ${field}(input: $input) ${selection} }`
	return graphqlOf(url, query, { input: variables }, headers)
}

const signIn = async (url: string, kind: string, credentials: object) =>
	call(url, kind, 'signIn', credentials, '{ token user { id } }')

const viewers = async (url: string, token: string) =>
	(
		await graphqlOf(
			url,
			'{ userViewer { id } staffViewer { id } }',
			{},
			bearer(token),
		)
	).body

const refused = (code: string) => ({
	errors: [expect.objectContaining({ extensions: { code } })],
})

describe('two user models', () => {
	it('sign each email in with its own model’s password', async () => {
		const { url, user, sam } = await server()
		const asStaff = await signIn(url, 'staff', staff)
		expect(asStaff.body).toMatchObject({
			data: { staffSignIn: { user: { id: sam.id } } },
		})
		expect(await viewers(url, tokenOf(asStaff.body, 'staffSignIn'))).toEqual({
			data: { userViewer: null, staffViewer: { id: sam.id } },
		})
		const asUser = await signIn(url, 'user', member)
		expect(await viewers(url, tokenOf(asUser.body, 'userSignIn'))).toEqual({
			data: { userViewer: { id: user.id }, staffViewer: null },
		})
		// A member's credentials are not a staff member's, nor the reverse.
		expect((await signIn(url, 'staff', member)).body).toMatchObject(
			refused('INVALID_CREDENTIALS'),
		)
		expect((await signIn(url, 'user', staff)).body).toMatchObject(
			refused('INVALID_CREDENTIALS'),
		)
	})

	it('keep signing up to the model that lists it', async () => {
		const { url } = await server()
		const closed = await call(url, 'staff', 'signUp', { ...staff })
		expect(JSON.stringify(closed.body)).toContain(
			'Unknown type \\"StaffSignUpInput\\"',
		)
	})

	it('refuse a reset link of the other model', async () => {
		const { url } = await server()
		await call(url, 'staff', 'requestPasswordReset', { email })
		await call(url, 'user', 'requestPasswordReset', { email })
		await expect.poll(() => outbox.length).toBe(2)
		const [forStaff, forUser] = outbox.map(tokenIn)
		const reset = async (kind: string, token = '') =>
			(await call(url, kind, 'resetPassword', { token, password: 'new one!' }))
				.body
		expect(await reset('user', forStaff)).toMatchObject(
			refused('INVALID_CREDENTIALS'),
		)
		expect(await reset('staff', forUser)).toMatchObject(
			refused('INVALID_CREDENTIALS'),
		)
		expect(await reset('staff', forStaff)).toEqual({
			data: { staffResetPassword: true },
		})
		expect(await reset('user', forUser)).toEqual({
			data: { userResetPassword: true },
		})
	})

	it('refuse a verification link of the other model', async () => {
		const { url, user, sam } = await server()
		for (const [kind, credentials] of [
			['staff', staff],
			['user', member],
		] as const) {
			const token = tokenOf(
				(await signIn(url, kind, credentials)).body,
				named(kind, 'signIn'),
			)
			await graphqlOf(
				url,
				`mutation { ${named(kind, 'sendVerificationEmail')} }`,
				{},
				bearer(token),
			)
		}
		await expect.poll(() => outbox.length).toBe(2)
		const [forStaff, forUser] = outbox.map(tokenIn)
		const verify = async (kind: string, token = '') =>
			(await call(url, kind, 'verifyEmail', { token })).body
		expect(await verify('user', forStaff)).toMatchObject(
			refused('INVALID_CREDENTIALS'),
		)
		expect(await verify('staff', forUser)).toMatchObject(
			refused('INVALID_CREDENTIALS'),
		)
		expect(await verify('staff', forStaff)).toEqual({
			data: { staffVerifyEmail: true },
		})
		expect(await StaffMember.findUnique({ where: { id: sam.id } }, M)).toMatchObject({
			emailVerified: true,
		})
		expect(await User.findUnique({ where: { id: user.id } }, M)).toMatchObject({
			emailVerified: false,
		})
	})

	it('count one email’s failed sign-ins apart in each model', async () => {
		await server()
		const client: Client = {
			address: '203.0.113.7',
			cookies: {
				settable: true,
				get: () => undefined,
				set: () => undefined,
				clear: () => undefined,
			},
		}
		const failed = async () =>
			StaffMember.signIn({ email, password: 'wrong password' }, { client }).catch(
				(error: unknown) => error,
			)
		for (let failure = 0; failure < 10; failure += 1) {
			expect(await failed()).toMatchObject({ code: 'INVALID_CREDENTIALS' })
		}
		expect(await failed()).toMatchObject({ code: 'TOO_MANY_ATTEMPTS' })
		await expect(User.signIn(member, { client })).resolves.toMatchObject({
			user: { email },
		})
	})
})
