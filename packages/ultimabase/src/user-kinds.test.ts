// User models' kinds (D-411): a name in lower camel case or a written kind,
// refused when shared or naming another caller; and what a plugin reads of
// a user caller, its model, id and subject.
import { afterEach, describe, expect, it } from 'vitest'
import { defineApp, defineModel, definePlugin, memory } from './index.ts'
import { setUserKind } from './internal.ts'
import { subjectOf, userOf } from './user-kinds.ts'

const users = definePlugin({ name: 'users', userModel: true })
const userModel = (name: string) =>
	defineModel({
		name,
		use: [users.use()],
		fields: (f) => ({ name: f.string() }),
	})

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
	await stop?.()
	stop = undefined
})

const start = async (...models: ReturnType<typeof userModel>[]) => {
	const app = defineApp({
		database: memory(),
		models,
		plugins: [users.plugin()],
	})
	await app.start()
	stop = async () => app.stop()
}

describe('a user model’s kind', () => {
	it('is its name in lower camel case, or the kind written on it', async () => {
		const staff = userModel('StaffMember')
		const member = userModel('Member')
		setUserKind(member, 'customer')
		await start(staff, member)
		const id = 'u1'
		expect(userOf({ kind: 'staffMember', user: { id } })).toStrictEqual({
			model: 'StaffMember',
			id,
			row: { id },
		})
		expect(subjectOf({ kind: 'customer', user: { id } })).toBe('Member:u1')
		expect(userOf({ kind: 'member', user: { id } })).toBeUndefined()
		expect(subjectOf({ kind: 'anonymous' })).toBeUndefined()
	})

	it.each([
		[
			'shared',
			['Staff', 'Admin'],
			'staff',
			'Staff and Admin both have the kind staff; write another kind on one.',
		],
		[
			'naming anonymous',
			['Anonymous'],
			undefined,
			'Anonymous: its kind is anonymous, which names the anonymous caller; write another kind.',
		],
		[
			'naming master',
			['Staff'],
			'master',
			'Staff: its kind is master, which names the master caller; write another kind.',
		],
		[
			'not in lower camel case',
			['Staff'],
			'Staff',
			'Staff: its kind "Staff" is not a word in lower camel case.',
		],
	])('stops startup when %s', async (_, names, kind, message) => {
		const models = names.map(userModel)
		const last = models.at(-1)
		if (kind !== undefined && last !== undefined) setUserKind(last, kind)
		const app = defineApp({
			database: memory(),
			models,
			plugins: [users.plugin()],
		})
		await expect(app.start()).rejects.toThrow(message)
	})
})
