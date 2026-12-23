// What else happens while a password, a link or an email is checked (D-483):
// the caller's transaction rolls back, another password is set, the email
// changes, a write fails.
import type { Adapter } from 'ultimabase'
import { memory, transaction } from 'ultimabase'
import { afterEach, expect, it, vi } from 'vitest'
import type { Email, PasswordOptions } from './index.ts'
import { PasswordAttempt } from './models.ts'
import {
	bearer,
	changeQuery,
	graphqlOf,
	M,
	started,
	tokenIn,
	User,
} from './test/app.ts'
import { PasswordToken } from './tokens.ts'

const outbox: Email[] = []
const releases: (() => void)[] = []
let stop: (() => Promise<void>) | undefined
afterEach(async () => {
	for (const release of releases.splice(0)) release()
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
	await stop?.()
	stop = undefined
	outbox.length = 0
})

const ada = { email: 'ada@example.com', password: 'correct horse' }

const sendEmail = async (email: Email) => {
	outbox.push(email)
}

async function server(options: PasswordOptions = {}, database = memory()) {
	const running = await started(
		{ signUp: ['name'], sendEmail, ...options },
		database,
	)
	stop = async () => running.app.stop()
	const user = await User.signUp({ ...ada, data: { name: 'Ada' } })
	return { ...running, user }
}

/** Holds the first caller of `pass` once armed, until `open`. */
function gate() {
	const { promise: opened, resolve: open } = Promise.withResolvers<void>()
	const { promise: reached, resolve: reach } = Promise.withResolvers<void>()
	releases.push(open)
	let armed = false
	return {
		open,
		reached,
		arm: () => {
			armed = true
		},
		pass: async () => {
			if (!armed) return
			armed = false
			reach()
			await opened
		},
	}
}

const signsIn = async (password: string) =>
	User.signIn({ email: ada.email, password }).then(
		() => true,
		() => false,
	)
const linkOf = (kind: Email['kind']) =>
	tokenIn(outbox.find((email) => email.kind === kind))

it('counts the failures of a transaction that rolls back', async () => {
	const { user } = await server()
	const codes: unknown[] = []
	for (let tried = 0; tried < 11; tried += 1) {
		await transaction(async () =>
			User.checkPassword({ id: user.id, password: 'wrong password' }, M),
		).catch((error: unknown) => codes.push(Reflect.get(Object(error), 'code')))
	}
	expect(codes).toEqual([
		...Array.from({ length: 10 }, () => 'INVALID_CREDENTIALS'),
		'TOO_MANY_ATTEMPTS',
	])
	expect(await PasswordAttempt.count({}, M)).toBe(10)
})

it('counts the emails of a transaction that rolls back', async () => {
	const { user } = await server()
	for (let sent = 0; sent < 3; sent += 1) {
		const rolledBack = transaction(async () => {
			await User.sendVerificationEmail({ id: user.id }, M)
			throw new Error('A later step failed.')
		})
		await expect(rolledBack).rejects.toThrow('A later step failed.')
	}
	await expect(
		User.sendVerificationEmail({ id: user.id }, M),
	).rejects.toMatchObject({ code: 'TOO_MANY_ATTEMPTS' })
})

it('refuses a change whose current password was replaced meanwhile', async () => {
	const held = gate()
	const real = globalThis.fetch
	vi.stubGlobal('fetch', async (at: string, init: RequestInit) => {
		if (!at.includes('pwnedpasswords')) return real(at, init)
		await held.pass()
		return new Response('')
	})
	// The breach check is skipped under test (D-209).
	vi.stubEnv('NODE_ENV', 'development')
	const { url, user } = await server({ breached: true })
	const { token } = await User.signIn(ada)
	held.arm()
	const input = {
		currentPassword: ada.password,
		newPassword: 'the thief’s password',
	}
	const change = graphqlOf(url, changeQuery, { input }, bearer(token))
	await held.reached
	await User.setPassword({ id: user.id, password: 'the owner’s one' }, M)
	held.open()
	expect((await change).body).toMatchObject({
		errors: [{ message: 'Wrong password.' }],
	})
	expect(await signsIn('the thief’s password')).toBe(false)
	expect(await signsIn('the owner’s one')).toBe(true)
})

it('sends no email-change link once the password that asked was replaced', async () => {
	const held = gate()
	const database = memory()
	const adapter: Adapter = {
		...database,
		write: async (write) => {
			const issues = write.changes.some(
				(change) =>
					change.kind === 'insert' && change.model === 'PasswordToken',
			)
			if (issues) await held.pass()
			return database.write(write)
		},
	}
	const { url, user } = await server({}, adapter)
	const { token } = await User.signIn(ada)
	held.arm()
	const request = graphqlOf(
		url,
		`mutation ($input: RequestEmailChangeInput!) { requestEmailChange(input: $input) }`,
		{ input: { newEmail: 'thief@example.com', currentPassword: ada.password } },
		bearer(token),
	)
	await held.reached
	await User.setPassword({ id: user.id, password: 'the owner’s one' }, M)
	held.open()
	expect((await request).body).toMatchObject({
		errors: [{ message: 'Wrong password.' }],
	})
	expect(outbox.filter(({ kind }) => kind === 'emailChange')).toEqual([])
	expect(await PasswordToken.count({}, M)).toBe(0)
})

it('ends the links of the old password with it, and of the old email', async () => {
	const { user } = await server()
	const { id } = user
	await User.requestPasswordReset({ email: ada.email })
	await transaction(async () => {
		await User.setPassword({ id, password: 'the owner’s one' }, M)
		expect(await PasswordToken.count({}, M)).toBe(0)
	})
	await User.sendVerificationEmail({ id }, M)
	expect(await PasswordToken.count({}, M)).toBe(1)
	await User.update({ where: { id }, data: { email: 'new@example.com' } }, M)
	expect(await PasswordToken.findMany({}, M)).not.toContainEqual(
		expect.objectContaining({ email: ada.email }),
	)
})

it('ends a link issued while a password was being set', async () => {
	const { user } = await server()
	// The link is stored once the password's own delete has run, and before
	// the password commits.
	await transaction(async () => {
		await User.setPassword({ id: user.id, password: 'the owner’s one' }, M)
		await User.requestEmailChange(
			{ id: user.id, newEmail: 'thief@example.com' },
			M,
		)
	})
	await vi.waitFor(async () => {
		expect(await PasswordToken.count({}, M)).toBe(0)
	})
})

it('keeps a reset link whose password failed to be written', async () => {
	const database = memory()
	let failing = false
	const adapter: Adapter = {
		...database,
		begin: async (options) => {
			const tx = await database.begin(options)
			return {
				find: async (read) => tx.find(read),
				count: async (read) => tx.count(read),
				aggregate: async (read) => tx.aggregate(read),
				write: async (write) => {
					const sets = write.changes.some(
						(change) =>
							change.kind === 'update' && change.model === 'PasswordHash',
					)
					if (failing && sets) {
						failing = false
						throw new Error('The connection was lost.')
					}
					return tx.write(write)
				},
				commit: async () => tx.commit(),
				rollback: async () => tx.rollback(),
			}
		},
	}
	await server({}, adapter)
	await User.requestPasswordReset({ email: ada.email })
	const reset = { token: linkOf('reset'), password: 'battery staple' }
	failing = true
	await expect(User.resetPassword(reset)).rejects.toThrow(
		'The connection was lost.',
	)
	await User.resetPassword(reset)
	expect(await signsIn('battery staple')).toBe(true)
})

it('uses up a reset link sent to an email the account has left', async () => {
	const { user } = await server()
	await User.requestPasswordReset({ email: ada.email })
	// Written around password's hooks, which delete the links of a left email.
	const token = linkOf('reset')
	const [stored] = await PasswordToken.findMany({}, M)
	await PasswordToken.update(
		{ where: { id: stored?.id ?? '' }, data: { email: 'left@example.com' } },
		M,
	)
	await expect(
		User.resetPassword({ token, password: 'battery staple' }),
	).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' })
	expect(await PasswordToken.count({}, M)).toBe(0)
	expect(await signsIn(ada.password)).toBe(true)
	expect(await User.findUnique({ where: { id: user.id } }, M)).toMatchObject({
		emailVerified: false,
	})
})

it('does not verify an email set while the link is opened', async () => {
	const held = gate()
	const database = memory()
	const adapter: Adapter = {
		...database,
		find: async (read) => {
			const rows = await database.find(read)
			if (read.model === 'AuthAccount') await held.pass()
			return rows
		},
	}
	const { user } = await server({}, adapter)
	await User.sendVerificationEmail({ id: user.id }, M)
	const token = linkOf('verify')
	held.arm()
	const verified = User.verifyEmail({ token }).catch((error: unknown) => error)
	await held.reached
	const where = { id: user.id }
	await User.update({ where, data: { email: 'other@example.com' } }, M)
	held.open()
	expect(await verified).toMatchObject({ code: 'INVALID_CREDENTIALS' })
	expect(await User.findUnique({ where }, M)).toMatchObject({
		email: 'other@example.com',
		emailVerified: false,
	})
})

it('verifies a user stored before it had an `email`', async () => {
	const database = memory()
	const { user } = await server({}, database)
	const { id } = user
	await User.sendVerificationEmail({ id }, M)
	// As D-162 found it: the account alone holds the address.
	await database.write({
		changes: [
			{
				kind: 'update',
				model: 'User',
				where: { id: { equals: id } },
				set: { email: null },
			},
		],
	})
	await User.verifyEmail({ token: linkOf('verify') })
	expect(await User.findUnique({ where: { id } }, M)).toMatchObject({
		emailVerified: true,
	})
})
