// A partial unique index whose filter holds no `not` is a unique target: its
// fields, and its filter's fields with the filter's values (D-454).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defineApp, defineModel, master, memory } from './index.ts'

const M = { as: master }
/** Run by the next `beforeCreate` of a ticket, once. */
let collide: (() => Promise<void>) | undefined

const Author = defineModel({
	name: 'Author',
	fields: (f) => ({ name: f.string() }),
})

const Ticket = defineModel({
	name: 'Ticket',
	fields: (f) => ({
		author: f.one(() => Author),
		// Not the index's: a create that targets it takes the index's value.
		status: f.string({ default: 'new' }),
		complaints: f.many(() => Complaint, { inverse: 'ticket' }),
	}),
	indexes: [{ fields: ['author'], unique: true, where: { status: 'open' } }],
}).with({
	hooks: {
		beforeCreate: async () => {
			const run = collide
			collide = undefined
			await run?.()
		},
	},
})

const Complaint = defineModel({
	name: 'Complaint',
	fields: (f) => ({ text: f.string(), ticket: f.one(() => Ticket) }),
})

const Hall = defineModel({
	name: 'Hall',
	fields: (f) => ({ seats: f.many(() => Seat, { inverse: 'hall' }) }),
})

const Seat = defineModel({
	name: 'Seat',
	fields: (f) => ({
		room: f.string(),
		leftAt: f.dateTime({ optional: true }),
		hall: f.one(() => Hall, { optional: true }),
	}),
	indexes: [{ fields: ['room'], unique: true, where: { leftAt: null } }],
})

const Code = defineModel({
	name: 'Code',
	fields: (f) => ({ value: f.string(), status: f.string() }),
	indexes: [
		{ fields: ['value'], unique: true, where: { status: { not: 'void' } } },
	],
})

const models = [Author, Ticket, Complaint, Hall, Seat, Code]

describe('a partial unique index as a target (D-454)', () => {
	let app: ReturnType<typeof defineApp>
	let author: string
	beforeEach(async () => {
		collide = undefined
		app = defineApp({ database: memory(), models })
		await app.start()
		author = (await Author.create({ data: { name: 'Ada' } }, M)).id
	})
	afterEach(async () => app.stop())

	const by = (status: string) => ({
		data: { author: { connect: { id: author } }, status },
	})

	it('finds, updates and deletes the row of its fields and its filter', async () => {
		await Ticket.create(by('closed'), M)
		const open = await Ticket.create(by('open'), M)
		const where = { author, status: 'open' } as const
		expect(await Ticket.findUnique({ where }, M)).toMatchObject({
			id: open.id,
		})
		const done = { where, data: { status: 'done' } }
		expect(await Ticket.update(done, M)).toMatchObject({ id: open.id })
		const again = await Ticket.create(by('open'), M)
		expect(await Ticket.delete({ where }, M)).toMatchObject({ id: again.id })
		expect(await Ticket.count({}, M)).toBe(2)
	})

	it('names no row by its fields alone, nor with another value', async () => {
		await Ticket.create(by('closed'), M)
		const message =
			'where must name id, a unique field or a unique index of Ticket, each with a value.'
		await expect(
			// @ts-expect-error -- the filter's value is left out
			Ticket.findUnique({ where: { author } }, M),
		).rejects.toThrow(message)
		await expect(
			// @ts-expect-error -- rows of another status share an author
			Ticket.findUnique({ where: { author, status: 'closed' } }, M),
		).rejects.toThrow(message)
		const is = { author: { is: { id: author } }, status: 'open' } as const
		// @ts-expect-error -- a target names a one by its id
		await expect(Ticket.findUnique({ where: is }, M)).rejects.toThrow(message)
		await expect(
			// @ts-expect-error -- the index's field is left out
			Ticket.findUnique({ where: { status: 'open' } }, M),
		).rejects.toThrow(message)
		const exactly = { where: { id: 'x', author, status: 'open' } } as const
		await expect(
			Ticket.upsert({ ...exactly, create: by('open').data, update: {} }, M),
		).rejects.toThrow('where must name exactly id')
	})

	it('creates an upsert with its filter, and refuses another value', async () => {
		const upsert = {
			where: { author, status: 'open' },
			create: { author: { connect: { id: author } } },
			update: { status: 'seen' },
		} as const
		const created = await Ticket.upsert(upsert, M)
		expect(created.status).toBe('open')
		expect(await Ticket.upsert(upsert, M)).toMatchObject({
			id: created.id,
			status: 'seen',
		})
		// @ts-expect-error -- a create is an object
		await expect(Ticket.upsert({ ...upsert, create: 'x' }, M)).rejects.toThrow(
			'data must be an object.',
		)
		const contradicted = {
			...upsert,
			create: { ...upsert.create, status: 'closed' },
		}
		await expect(Ticket.upsert(contradicted, M)).rejects.toMatchObject({
			code: 'INVALID_QUERY',
			path: 'create.status',
			message: `create.status must be "open", as the where's index holds.`,
		})
	})

	it('connects or creates the one row, by a one and a many', async () => {
		const ticket = {
			connectOrCreate: {
				where: { author, status: 'open' },
				create: { author: { connect: { id: author } } },
			},
		} as const
		const complain = async (text: string) =>
			Complaint.create({ data: { text, ticket }, include: { ticket: true } }, M)
		const first = await complain('late')
		const second = await complain('cold')
		expect(first.ticket).toMatchObject({ status: 'open' })
		expect(second.ticket?.id).toBe(first.ticket?.id)
		const seat = { where: { room: 'a', leftAt: null }, create: { room: 'a' } }
		const seats = { connectOrCreate: [seat] }
		const hall = await Hall.create({ data: { seats } }, M)
		const other = await Hall.create({ data: { seats } }, M)
		const found = await Seat.findUnique(
			{ where: { room: 'a', leftAt: null }, include: { hall: true } },
			M,
		)
		expect(found?.hall?.id).toBe(other.id)
		expect(hall.id).not.toBe(other.id)
		expect(await Seat.count({}, M)).toBe(1)
		const grace = (await Author.create({ data: { name: 'Grace' } }, M)).id
		const contradicted = {
			connectOrCreate: {
				where: { author: grace, status: 'open' },
				create: { author: { connect: { id: grace } }, status: 'x' },
			},
		} as const
		await expect(
			Complaint.create({ data: { text: 'x', ticket: contradicted } }, M),
		).rejects.toMatchObject({
			code: 'INVALID_QUERY',
			path: 'data.ticket.connectOrCreate.create.status',
		})
	})

	it('undoes a raced create and runs it once more (D-417)', async () => {
		const ticket = {
			connectOrCreate: {
				where: { author, status: 'open' },
				create: { author: { connect: { id: author } } },
			},
		} as const
		// The hook's ticket makes the create fail on the index, then is undone.
		collide = async () => {
			await Ticket.create(by('open'), M)
		}
		const upserted = await Ticket.upsert(
			{ ...ticket.connectOrCreate, update: { status: 'seen' } },
			M,
		)
		expect(upserted.status).toBe('open')
		await Ticket.update(
			{ where: { id: upserted.id }, data: by('done').data },
			M,
		)
		collide = async () => {
			await Ticket.create(by('open'), M)
		}
		const complaint = await Complaint.create(
			{ data: { text: 'x', ticket }, include: { ticket: true } },
			M,
		)
		expect(complaint.ticket?.status).toBe('open')
		const statuses = await Ticket.findMany({ orderBy: { status: 'asc' } }, M)
		expect(statuses.map((each) => each.status)).toStrictEqual(['done', 'open'])
	})

	it('is no target with a not in its filter', async () => {
		await Code.create({ data: { value: 'a', status: 'live' } }, M)
		await expect(
			// @ts-expect-error -- `not` is no value a where repeats
			Code.findUnique({ where: { value: 'a', status: 'live' } }, M),
		).rejects.toThrow('where must name id')
		// A key left `undefined` is left out (D-84).
		await expect(
			// @ts-expect-error -- `not` is no value a where repeats
			Code.findUnique({ where: { value: 'a', status: undefined } }, M),
		).rejects.toThrow('where must name id')
	})
})
