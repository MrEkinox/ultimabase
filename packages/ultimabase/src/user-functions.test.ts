// A plugin's functions for each user model (D-411): declared once, built for
// each user model whose `use` lists the plugin, its kind in front of each
// function's name and each type's, or startup stops.
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { ExposedFunction } from './index.ts'
import {
	allow,
	defineApp,
	defineFunction,
	defineModel,
	definePlugin,
	defineType,
	memory,
} from './index.ts'

let exposed: readonly ExposedFunction[] = []
let named = (kind: string) => `${kind}Greet`
const greeter = definePlugin({
	name: 'greeter',
	userModel: true,
	userFunctions: (user) => {
		const Greeting = defineType({
			name: user.type('Greeting'),
			fields: { text: z.string() },
		})
		return [
			defineFunction({
				name: named(user.kind),
				output: Greeting,
				run: () => ({ text: `Hi from ${user.model.model.name}` }),
			}).with({ access: allow.public }),
		]
	},
	start: ({ functions }) => {
		exposed = functions
	},
})
// A user model listing another plugin only: none of greeter's.
const other = definePlugin({ name: 'other', userModel: true })
const userModel = (name: string, use = [greeter.use()]) =>
	defineModel({
		name,
		use,
		fields: (f) => ({ name: f.string() }),
	})

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
	await stop?.()
	stop = undefined
	named = (kind) => `${kind}Greet`
})

const start = async () => {
	const app = defineApp({
		database: memory(),
		models: [
			userModel('User'),
			userModel('StaffMember'),
			userModel('Guest', [other.use()]),
		],
		plugins: [greeter.plugin(), other.plugin()],
	})
	await app.start()
	stop = async () => app.stop()
}

describe('a plugin’s user functions', () => {
	it('exist for each user model listing the plugin, named after its kind', async () => {
		await start()
		expect(
			exposed.map(({ name, output }) => [
				name,
				output?.kind === 'type' ? output.type.name : undefined,
			]),
		).toStrictEqual([
			['userGreet', 'UserGreeting'],
			['staffMemberGreet', 'StaffMemberGreeting'],
		])
		const greet = exposed.find(({ name }) => name === 'staffMemberGreet')
		await expect(greet?.run(undefined, {})).resolves.toStrictEqual({
			text: 'Hi from StaffMember',
		})
	})

	it.each([
		[
			'without the kind',
			() => 'greet',
			'greet for the kind user: name it with user.name, userGreet.',
		],
		[
			'with the kind and no word after it',
			(kind: string) => `${kind}greet`,
			'usergreet for the kind user',
		],
	])('stop startup when named %s', async (_, name, message) => {
		named = name
		await expect(start()).rejects.toThrow(
			`greeter.userFunctions names ${message}`,
		)
	})
})
