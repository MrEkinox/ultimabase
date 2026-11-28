// auth's ownership rules and default with two user models (D-411): each
// follows the model it points at, and a caller of another model never
// matches, even with an equal id.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
	allow,
	defineApp,
	defineModel,
	definePlugin,
	master,
	memory,
} from 'ultimabase'
import { currentUser, isOwner, isSelf } from './index.ts'

const users = definePlugin({ name: 'users', userModel: true })
const M = { as: master }

const User = defineModel({
	name: 'User',
	use: [users.use()],
	fields: (f) => ({ name: f.string() }),
}).with({ access: { read: allow.public, update: isSelf } })

const StaffMember = defineModel({
	name: 'StaffMember',
	use: [users.use()],
	fields: (f) => ({ name: f.string() }),
})

const Note = defineModel({
	name: 'Note',
	fields: (f) => ({
		title: f.string(),
		author: f.one(() => User, { default: currentUser }),
	}),
}).with({
	access: {
		read: isOwner('author'),
		create: isOwner('author'),
		update: isOwner('author'),
	},
})

// Who wrote it, when a user did.
const Visit = defineModel({
	name: 'Visit',
	fields: (f) => ({
		by: f.one(() => User, { optional: true, default: currentUser }),
	}),
}).with({ access: { read: allow.public, create: allow.public } })

const denied = { code: 'ACCESS_DENIED' }
let stop: (() => Promise<void>) | undefined
let ada: { readonly kind: 'user'; readonly user: { readonly id: string } }
// A staff member whose id is Ada's: never Ada.
let staff: { readonly kind: string; readonly user: { readonly id: string } }

beforeEach(async () => {
	const app = defineApp({
		database: memory(),
		models: [User, StaffMember, Note, Visit],
		plugins: [users.plugin()],
	})
	await app.start()
	stop = async () => app.stop()
	const { id } = await User.create({ data: { name: 'Ada' } }, M)
	ada = { kind: 'user', user: { id } }
	staff = { kind: 'staffMember', user: { id } }
})

afterEach(async () => {
	await stop?.()
	stop = undefined
})

describe('with two user models', () => {
	it('isSelf holds for a caller of the record’s own model only', async () => {
		const where = { id: ada.user.id }
		const data = { name: 'Ada L.' }
		await expect(
			User.update({ where, data }, { as: staff }),
		).rejects.toMatchObject(denied)
		await User.update({ where, data }, { as: ada })
		expect(await User.findUnique({ where }, M)).toMatchObject(data)
	})

	it('currentUser is a caller of the relation’s target only', async () => {
		const byAda = await Visit.create({ data: {} }, { as: ada })
		const byStaff = await Visit.create({ data: {} }, { as: staff })
		const by = (id: string) =>
			Visit.findUnique({ where: { id }, select: { by: true } }, M)
		expect(await by(byAda.id)).toMatchObject({ by: { id: ada.user.id } })
		expect(await by(byStaff.id)).toStrictEqual({ by: null })
	})

	it('isOwner reads and writes for a caller of the target’s model only', async () => {
		const note = await Note.create({ data: { title: 'Mine' } }, { as: ada })
		expect(await Note.findMany({}, { as: ada })).toMatchObject([note])
		expect(await Note.findMany({}, { as: staff })).toStrictEqual([])
		const where = { id: note.id }
		const data = { title: 'Ours' }
		// Its filter hides Ada's note from the staff member.
		await expect(
			Note.update({ where, data }, { as: staff }),
		).rejects.toMatchObject({ code: 'NOT_FOUND' })
		await Note.update({ where, data }, { as: ada })
		const author = { connect: { id: ada.user.id } }
		await expect(
			Note.create({ data: { title: 'Hers', author } }, { as: staff }),
		).rejects.toMatchObject(denied)
		expect(await Note.count({}, M)).toBe(1)
	})
})
