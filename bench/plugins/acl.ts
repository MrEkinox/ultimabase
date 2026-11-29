// acl (D-124): a user's list, update and create on a model with per-row
// rights, beside the same model without them. Both applications complete the
// user caller with its roles, which the ACL filter reads.
import { randomUUID } from 'node:crypto'
import { ACL, acl, aclPlugin } from '@ultimabase/acl'
import { defineRole, rolesPlugin } from '@ultimabase/roles'
import { allow, defineApp, defineModel } from 'ultimabase'
import { asUser } from '../../packages/testing/src/as-user.ts'
import type { Suite } from './shared.ts'
import { M } from './shared.ts'

const Role = defineRole({ name: 'Role', members: () => User })

const User = defineModel({
	name: 'User',
	fields: (f) => ({
		email: f.string(),
		roles: f.many(() => Role, { inverse: 'members' }),
	}),
})

const Note = defineModel({
	name: 'Note',
	use: [
		acl({
			default: ({ caller }) =>
				caller.kind === 'user'
					? new ACL().allowUser(caller.user)
					: new ACL().allowPublic('read'),
		}),
	],
	fields: (f) => ({ title: f.string() }),
}).with({ access: allow.public })

const Plain = defineModel({
	name: 'Note',
	fields: (f) => ({ title: f.string() }),
}).with({ access: allow.public })

const names = {
	list: 'findMany, 25 rows of 50, as a user',
	update: 'update by id, as a user',
	create: 'create, as a user',
} as const

/** The user, a member of the role Editor. */
async function editor() {
	const role = await Role.create({ data: { name: 'Editor' } }, M)
	const data = {
		email: 'ada@example.com',
		roles: { connect: [{ id: role.id }] },
	}
	const user = await User.create({ data }, M)
	return { role, user, as: { as: asUser(user) } }
}

export const aclSuite: Suite = {
	plugin: 'acl',
	with: {
		app: (database, logger) =>
			defineApp({
				database,
				plugins: [rolesPlugin(), aclPlugin()],
				models: [Role, User, Note],
				logger,
			}),
		cases: async () => {
			const { role, user, as } = await editor()
			// Every other row hidden; the others read by the public, the role or
			// the user.
			const rights = [
				new ACL().allowPublic('read'),
				new ACL().allowRole(role),
				new ACL().allowUser(user),
			]
			const data = Array.from({ length: 50 }, (_, index) => ({
				title: `note ${index}`,
				acl:
					(index % 2 === 1 ? undefined : rights[(index / 2) % 3]) ?? new ACL(),
			}))
			await Note.createMany({ data }, M)
			const mine = { title: 'mine', acl: new ACL().allowUser(user) }
			const { id } = await Note.create({ data: mine }, M)
			return [
				{
					name: names.list,
					run: async () => Note.findMany({ take: 25 }, as),
				},
				{
					name: names.update,
					run: async () =>
						Note.update({ where: { id }, data: { title: randomUUID() } }, as),
				},
				{
					name: names.create,
					run: async () => Note.create({ data: { title: 'new' } }, as),
				},
			]
		},
	},
	without: {
		app: (database, logger) =>
			defineApp({
				database,
				plugins: [rolesPlugin()],
				models: [Role, User, Plain],
				logger,
			}),
		cases: async () => {
			const { as } = await editor()
			const data = Array.from({ length: 50 }, (_, index) => ({
				title: `note ${index}`,
			}))
			await Plain.createMany({ data }, M)
			const { id } = await Plain.create({ data: { title: 'mine' } }, M)
			return [
				{
					name: names.list,
					run: async () => Plain.findMany({ take: 25 }, as),
				},
				{
					name: names.update,
					run: async () =>
						Plain.update({ where: { id }, data: { title: randomUUID() } }, as),
				},
				{
					name: names.create,
					run: async () => Plain.create({ data: { title: 'new' } }, as),
				},
			]
		},
	},
}
