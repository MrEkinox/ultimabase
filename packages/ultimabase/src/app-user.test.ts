// `AppUser` (D-333, D-411): a plugin's own model relating to it is copied for
// each user model listing the plugin, stored beside its table; the user model
// gains no field, and a deleted user takes the rows that cascade with it.
import { afterEach, describe, expect, it } from 'vitest'
import type { PluginTypes } from './index.ts'
import {
	AppUser,
	copyOf,
	defineApp,
	defineModel,
	definePlugin,
	master,
	memory,
} from './index.ts'
import { schemaOf } from './lifecycle.ts'

const M = { as: master }
const manifest = {
	name: 'test-plugin',
	version: '1.0.0',
	peerDependencies: { ultimabase: '*' },
}

const users = definePlugin({ name: 'users', userModel: true })

const Badge = defineModel({
	name: 'BadgesBadge',
	fields: (f) => ({
		label: f.string(),
		holder: f.one(() => AppUser, { onDelete: 'cascade' }),
	}),
	indexes: [{ fields: ['holder', 'label'], unique: true }],
})
interface Badges extends PluginTypes {
	readonly name: 'badges'
}
const badges = definePlugin<Badges>({
	name: 'badges',
	manifest,
	models: [Badge],
})

const Account = defineModel({
	name: 'Account',
	use: [users.use(), badges.use()],
	fields: (f) => ({ name: f.string() }),
})
const Member = defineModel({
	name: 'Member',
	dbName: 'members',
	use: [users.use(), badges.use()],
	fields: (f) => ({ name: f.string() }),
})
// A user model whose use does not list badges has no badges.
const Guest = defineModel({
	name: 'Guest',
	use: [users.use()],
	fields: (f) => ({ name: f.string() }),
})

const options = {
	database: memory(),
	plugins: [users.plugin(), badges.plugin()],
	models: [Account, Member, Guest],
}
const app = defineApp(options)
afterEach(async () => app.stop())

describe('a relation to AppUser', () => {
	it('is copied for each user model listing its plugin, which gains no field', () => {
		const { models } = schemaOf(options)
		const model = (name: string) => models.find((each) => each.name === name)
		expect(models.map(({ name, dbName }) => [name, dbName])).toStrictEqual([
			['Account', undefined],
			['Member', 'members'],
			['Guest', undefined],
			['AccountBadgesBadge', undefined],
			['MemberBadgesBadge', 'members_badges_badge'],
		])
		const holder = (name: string) =>
			model(name)?.fields.find((field) => field.name === 'holder')
		expect(holder('AccountBadgesBadge')).toMatchObject({
			target: 'Account',
			stored: true,
		})
		expect(holder('MemberBadgesBadge')).toMatchObject({ target: 'Member' })
		expect(model('Account')?.fields.map((field) => field.kind)).not.toContain(
			'many',
		)
	})

	it('connects, filters, includes, and cascades from its own user model', async () => {
		await app.start()
		const ada = await Account.create({ data: { name: 'Ada' } }, M)
		const grace = await Account.create({ data: { name: 'Grace' } }, M)
		const bob = await Member.create({ data: { name: 'Bob' } }, M)
		const accounts = copyOf(Badge, 'Account')
		const members = copyOf(Badge, 'Member')
		for (const [holder, label] of [
			[ada.id, 'first'],
			[grace.id, 'first'],
		] as const) {
			await accounts.create(
				{ data: { label, holder: { connect: { id: holder } } } },
				M,
			)
		}
		const badge = { label: 'first', holder: { connect: { id: bob.id } } }
		await members.create({ data: badge }, M)
		const held = await accounts.findMany(
			{
				where: { holder: { is: { id: ada.id } } },
				include: { holder: { select: { id: true } } },
			},
			M,
		)
		expect(held.map((one) => one.holder?.id)).toEqual([ada.id])
		await expect(
			accounts.create(
				{ data: { label: 'first', holder: { connect: { id: ada.id } } } },
				M,
			),
		).rejects.toMatchObject({ code: 'UNIQUE_VIOLATION' })
		// A member's badge relates to a member, not to an account.
		await expect(
			members.create(
				{ data: { label: 'second', holder: { connect: { id: ada.id } } } },
				M,
			),
		).rejects.toMatchObject({ code: 'NOT_FOUND' })
		await Account.delete({ where: { id: ada.id } }, M)
		const left = await accounts.findMany(
			{ include: { holder: { select: { id: true } } } },
			M,
		)
		expect(left.map((one) => one.holder?.id)).toEqual([grace.id])
		expect(await members.count({}, M)).toBe(1)
	})
})

/** The message startup stops with, if it does. */
async function refusal(options: {
	readonly plugins: readonly unknown[]
	readonly models: readonly unknown[]
}): Promise<string | undefined> {
	const made: unknown = Reflect.apply(defineApp, undefined, [
		{ database: memory(), ...options },
	])
	const start: unknown = Reflect.get(Object(made), 'start')
	try {
		if (typeof start === 'function') await Reflect.apply(start, made, [])
	} catch (error) {
		return error instanceof Error ? error.message : String(error)
	}
	const stop: unknown = Reflect.get(Object(made), 'stop')
	if (typeof stop === 'function') await Reflect.apply(stop, made, [])
	return undefined
}

describe('AppUser is refused', () => {
	it('when no user model lists its plugin', async () => {
		const Plain = defineModel({
			name: 'Plain',
			fields: (f) => ({ name: f.string() }),
		})
		const message =
			'BadgesBadge: the badges plugin needs a user model whose use lists it, and none does.'
		for (const models of [[Plain], [Guest]]) {
			expect(
				await refusal({ plugins: [users.plugin(), badges.plugin()], models }),
			).toBe(message)
		}
	})

	it('when a copy takes the name of another model', async () => {
		const Taken = defineModel({
			name: 'AccountBadgesBadge',
			fields: (f) => ({ name: f.string() }),
		})
		expect(await refusal({ ...options, models: [Account, Taken] })).toBe(
			'AccountBadgesBadge: badges copies BadgesBadge for Account under this name, which another model has.',
		)
	})

	it('on a model of the application', async () => {
		const Post = defineModel({
			name: 'Post',
			fields: (f) => ({ author: f.one(() => AppUser) }),
		})
		expect(
			await refusal({ plugins: [users.plugin()], models: [Guest, Post] }),
		).toBe('Post.author: relate to Guest itself, not to AppUser.')
		expect(await refusal({ plugins: [], models: [Post] })).toBe(
			'Post.author: relate to the user model itself, not to AppUser.',
		)
	})

	it('in models', async () => {
		expect(
			await refusal({ plugins: [users.plugin()], models: [Guest, AppUser] }),
		).toBe(
			'models lists AppUser, which stands for the user model; list the user model instead.',
		)
	})
})
