// An update's own `where` rule still holds after the write when the write
// itself changes the answer: its filter reads the row again through a
// relation (D-476), or the write changes other rows its filter reads.
import { asUser } from '@ultimabase/testing'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { allow, defineApp, defineModel, master, memory } from './index.ts'

const M = { as: master }
const ada = { as: asUser({ id: 'ada' }) }
const open = { status: 'open' }

const Project = defineModel({
	name: 'Project',
	fields: (f) => ({
		name: f.string(),
		tasks: f.many(() => Task, { inverse: 'project' }),
	}),
}).with({
	access: {
		read: allow.public,
		update: ({ where }) => where({ tasks: { every: open } }),
	},
})

/** A user updates the tasks of a project whose tasks are all open. */
const Task = defineModel({
	name: 'Task',
	fields: (f) => ({
		status: f.string(),
		title: f.string({ optional: true }),
		project: f.one(() => Project, { optional: true }),
	}),
}).with({
	access: {
		read: allow.public,
		create: allow.public,
		update: ({ where }) =>
			where({
				OR: [{ project: { is: { tasks: { every: open } } } }, { title: 'no' }],
			}),
	},
})

let app: ReturnType<typeof defineApp>
let project: { id: string }
let task: { id: string }
beforeEach(async () => {
	app = defineApp({ database: memory(), models: [Project, Task] })
	await app.start()
	project = await Project.create({ data: { name: 'p' } }, M)
	const by = { connect: { id: project.id } }
	task = await Task.create({ data: { ...open, project: by } }, M)
})
afterEach(async () => app.stop())

const statuses = async () =>
	(await Task.findMany({}, M)).map((each) => each.status)

it('refuses the update that takes its row out of the rule', async () => {
	const where = { id: task.id }
	const data = { status: 'closed' }
	const refused = { code: 'ACCESS_DENIED', message: 'Task update refused.' }
	await expect(Task.update({ where, data }, ada)).rejects.toMatchObject(refused)
	await expect(Task.updateMany({ where, data }, ada)).rejects.toMatchObject(
		refused,
	)
	expect(await statuses()).toEqual(['open'])
	const named = { where, data: { title: 't' } }
	expect(await Task.update(named, ada)).toMatchObject({ title: 't' })
})

it('refuses the update whose nested create takes its row out', async () => {
	const tasks = { create: [{ status: 'closed' }] }
	const written = Project.update(
		{ where: { id: project.id }, data: { name: 'q', tasks } },
		ada,
	)
	await expect(written).rejects.toMatchObject({
		code: 'ACCESS_DENIED',
		message: 'Project update refused.',
	})
	expect(await statuses()).toEqual(['open'])
})
