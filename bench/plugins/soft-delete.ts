// soft-delete (D-17, D-89, D-96): a user's list beside a trash as large as
// it, a soft delete and a restore, beside a model that deletes for good.
import { softDelete, softDeletePlugin } from '@ultimabase/soft-delete'
import { allow, defineApp, defineModel } from 'ultimabase'
import { asUser } from '../../packages/testing/src/as-user.ts'
import type { Suite } from './shared.ts'
import { M } from './shared.ts'

const U = { as: asUser({ id: '00000000-0000-4000-8000-000000000000' }) }

const Post = defineModel({
	name: 'Post',
	use: [softDelete()],
	fields: (f) => ({ title: f.string() }),
}).with({ access: allow.public })

const Plain = defineModel({
	name: 'Post',
	fields: (f) => ({ title: f.string() }),
}).with({ access: allow.public })

const names = {
	list: 'findMany, 25 rows, as a user',
	delete: 'delete by id, as a user',
} as const

const fifty = Array.from({ length: 50 }, (_, index) => ({
	title: `post ${index}`,
}))

export const softDeleteSuite: Suite = {
	plugin: 'soft-delete',
	with: {
		app: (database, logger) =>
			defineApp({
				database,
				plugins: [softDeletePlugin()],
				models: [Post],
				logger,
			}),
		cases: async () => {
			// 25 rows read, 25 in the trash.
			const made = await Post.createManyAndReturn({ data: fifty }, M)
			const trashed = made.filter((_, index) => index % 2 === 1)
			const where = { id: { in: trashed.map(({ id }) => id) } }
			await Post.deleteMany({ where }, M)
			const created = async () =>
				(await Post.create({ data: { title: 'gone' } }, M)).id
			return [
				{
					name: names.list,
					run: async () => Post.findMany({ take: 25 }, U),
				},
				{
					name: names.delete,
					prepare: created,
					run: async (id) => Post.delete({ where: { id } }, U),
				},
				{
					name: 'restore by id, as a user',
					prepare: async () => {
						const id = await created()
						await Post.delete({ where: { id } }, M)
						return id
					},
					run: async (id) => Post.restore({ where: { id } }, U),
				},
			]
		},
	},
	without: {
		app: (database, logger) => defineApp({ database, models: [Plain], logger }),
		cases: async () => {
			await Plain.createMany({ data: fifty }, M)
			return [
				{
					name: names.list,
					run: async () => Plain.findMany({ take: 25 }, U),
				},
				{
					name: names.delete,
					prepare: async () =>
						(await Plain.create({ data: { title: 'gone' } }, M)).id,
					run: async (id) => Plain.delete({ where: { id } }, U),
				},
			]
		},
	},
}
