// A default virtual of the user is for who reads the user: a sign-in and an
// email read the row without it (D-357, D-483).
import { expect, it } from 'vitest'
import { authPlugin, defineUser } from '@ultimabase/auth'
import { httpPlugin } from '@ultimabase/http'
import { allow, defineApp, memory } from 'ultimabase'
import type { Logger } from 'ultimabase'
import { z } from 'zod'
import { password, passwordPlugin } from './index.ts'
import type { Email } from './index.ts'

let down = false
const Member = defineUser({
	name: 'User',
	use: [password()],
	fields: (f) => ({
		cost: f.virtual(z.number()).with({ access: allow.private }),
	}),
}).with({
	virtuals: {
		cost: {
			run: () => {
				if (down) throw new Error('billing is down')
				return 0
			},
		},
	},
})

const quiet: Logger = {
	info: () => undefined,
	warn: () => undefined,
	error: () => undefined,
	child: () => quiet,
}

it('signs in and sends an email without running a default virtual', async () => {
	const outbox: Email[] = []
	const app = defineApp({
		database: memory(),
		plugins: [
			httpPlugin({ port: 0 }),
			authPlugin(),
			passwordPlugin({
				sendEmail: async (email) => {
					outbox.push(email)
				},
			}),
		],
		models: [Member],
		logger: quiet,
	})
	await app.start()
	try {
		const ada = { email: 'ada@example.com', password: 'correct horse' }
		await Member.signUp({ ...ada, data: {} })
		down = true
		const signed = await Member.signIn(ada)
		await Member.requestPasswordReset({ email: ada.email })
		expect(signed.token).not.toBe('')
		expect(outbox.map(({ user }) => user)).toEqual([
			expect.objectContaining({ email: ada.email }),
		])
	} finally {
		await app.stop()
	}
})
