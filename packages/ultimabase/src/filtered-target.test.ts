// A unique target with filters next to it (D-437): the row must match
// them too, or it is not found; upsert, connectOrCreate and cursor take
// the target alone.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Adapter } from './adapter.ts'
import { defineApp, defineModel, master, memory } from './index.ts'

const M = { as: master }

const Request = defineModel({
	name: 'Request',
	fields: (f) => ({
		email: f.string({ unique: true }),
		status: f.string(),
		note: f.string({ optional: true }),
		lines: f.many(() => Line, { inverse: 'request' }),
	}),
})

const Line = defineModel({
	name: 'Line',
	fields: (f) => ({
		qty: f.number({ integer: true }),
		request: f.one(() => Request, { optional: true }),
	}),
})

/** The memory adapter, counting the reads of `Line` its transactions run. */
let lineReads = 0
function counting(): Adapter {
	const base = memory()
	return {
		...base,
		begin: async (options) => {
			const tx = await base.begin(options)
			return {
				...tx,
				find: async (read) => {
					if (read.model === 'Line') lineReads += 1
					return tx.find(read)
				},
			}
		},
	}
}

const invalid = (message: string) => ({ code: 'INVALID_QUERY', message })
const notFound = { code: 'NOT_FOUND', message: 'No Request matches.' }
const strict = (path: string, model: string) =>
	invalid(
		`${path} must name exactly id, a unique field or a unique index of ${model}.`,
	)

describe('a unique target with filters', () => {
	let app: ReturnType<typeof defineApp>
	let id: string
	beforeEach(async () => {
		app = defineApp({ database: counting(), models: [Request, Line] })
		await app.start()
		const data = { email: 'a@x.io', status: 'pending' }
		id = (await Request.create({ data }, M)).id
	})
	afterEach(async () => app.stop())

	const status = async () =>
		(await Request.findUnique({ where: { id } }, M))?.status

	// The reads of `Line` a nested delete of three lines takes.
	const listReads = async (filtered: boolean) => {
		const lines = await Promise.all(
			[1, 2, 3].map(async (qty) =>
				Line.create({ data: { qty, request: { connect: { id } } } }, M),
			),
		)
		const items = lines.map((line) =>
			filtered ? { id: line.id, qty: line.qty } : { id: line.id },
		)
		lineReads = 0
		await Request.update(
			{ where: { id }, data: { lines: { delete: items } } },
			M,
		)
		return lineReads
	}

	it('finds the row only when it matches them', async () => {
		const found = await Request.findUnique(
			{ where: { email: 'a@x.io', status: 'pending' } },
			M,
		)
		expect(found?.id).toBe(id)
		const where = { id, status: { not: 'pending' } }
		expect(await Request.findUnique({ where }, M)).toBeNull()
	})

	it('updates the row only when it matches them', async () => {
		const accept = { status: 'accepted' }
		const where = { id, status: 'pending' }
		await Request.update({ where, data: accept }, M)
		expect(await status()).toBe('accepted')
		// The same update again finds the row changed.
		await expect(
			Request.update({ where, data: accept }, M),
		).rejects.toMatchObject(notFound)
	})

	it('writes no field the filters name when the row does not match', async () => {
		// Neither by id nor by another unique, the row loaded or not.
		for (const where of [
			{ id, status: 'accepted' },
			{ email: 'a@x.io', status: 'accepted' },
		]) {
			await expect(
				Request.update({ where, data: { note: 'late' } }, M),
			).rejects.toMatchObject(notFound)
		}
		expect((await Request.findUnique({ where: { id } }, M))?.note).toBeNull()
		await Request.update(
			{ where: { email: 'a@x.io', status: 'pending' }, data: { note: 'ok' } },
			M,
		)
		expect((await Request.findUnique({ where: { id } }, M))?.note).toBe('ok')
	})

	it('returns the row it wrote when a nested filter names a written field', async () => {
		// The row is found again by its target alone, not by filters the
		// write just made false.
		for (const filter of [
			{ OR: [{ status: 'pending' }] },
			{ NOT: { status: 'done' } },
			{ AND: [{ status: 'pending' }] },
		]) {
			await Request.update({ where: { id }, data: { status: 'pending' } }, M)
			const where = { email: 'a@x.io', ...filter }
			const row = await Request.update({ where, data: { status: 'done' } }, M)
			expect(row).toMatchObject({ id, status: 'done' })
		}
	})

	it('reads the rows of a list together, their filters included', async () => {
		expect(await listReads(true)).toBe(await listReads(false))
	})

	it('deletes the row only when it matches them', async () => {
		const where = { id, status: 'accepted' }
		await expect(Request.delete({ where }, M)).rejects.toMatchObject(notFound)
		expect(await status()).toBe('pending')
		await Request.delete({ where: { id, status: 'pending' } }, M)
		expect(await status()).toBeUndefined()
	})

	it('deletes a row it reads relations of only when it matches', async () => {
		const include = { lines: true }
		const where = { id, status: 'accepted' }
		await expect(Request.delete({ where, include }, M)).rejects.toMatchObject(
			notFound,
		)
		const removed = await Request.delete(
			{ where: { id, status: 'pending' }, include },
			M,
		)
		expect(removed.lines).toStrictEqual([])
	})

	it('reaches nested rows only when they match theirs', async () => {
		const [one, two] = await Promise.all(
			[1, 2].map(async (qty) =>
				Line.create({ data: { qty, request: { connect: { id } } } }, M),
			),
		)
		const a = one?.id ?? ''
		const b = two?.id ?? ''
		const write = async (lines: object) =>
			Request.update({ where: { id }, data: { lines } }, M)
		// Two items of one target, whose other filters differ.
		await expect(
			write({
				update: [
					{ where: { id: a, qty: 1 }, data: { qty: 3 } },
					{ where: { id: a, qty: 2 }, data: { qty: 4 } },
				],
			}),
		).rejects.toMatchObject({
			code: 'NOT_FOUND',
			message: 'No Line matches data.lines.update.1.where.',
		})
		await expect(write({ delete: [{ id: b, qty: 1 }] })).rejects.toMatchObject({
			code: 'NOT_FOUND',
			message: 'No Line matches data.lines.delete.0.',
		})
		const lines = {
			update: [{ where: { id: a, qty: 1 }, data: { qty: 3 } }],
			delete: [{ id: b, qty: { gte: 2 } }],
		}
		await Request.update({ where: { id }, data: { lines } }, M)
		const left = await Line.findMany({}, M)
		expect(left.map(({ qty }) => qty)).toStrictEqual([3])
	})

	it('needs a target, each of its fields with a value', async () => {
		const message =
			'where must name id, a unique field or a unique index of Request, each with a value.'
		await expect(
			// @ts-expect-error -- filters alone are no target
			Request.findUnique({ where: { status: 'pending' } }, M),
		).rejects.toMatchObject(invalid(message))
		await expect(
			// @ts-expect-error -- null is no value of a target
			Request.findUnique({ where: { email: null, status: 'pending' } }, M),
		).rejects.toMatchObject(invalid(message))
		await expect(
			Request.update(
				// @ts-expect-error -- a target's field takes a value, not a filter
				{ where: { email: { startsWith: 'a' } }, data: {} },
				M,
			),
		).rejects.toMatchObject(invalid(message))
	})

	it('keeps the target alone for upsert, connectOrCreate and cursor', async () => {
		const where = { email: 'a@x.io', status: 'pending' }
		await expect(
			Request.upsert(
				// @ts-expect-error -- upsert takes the target alone
				{ where, create: { ...where }, update: {} },
				M,
			),
		).rejects.toMatchObject(strict('where', 'Request'))
		await expect(
			Line.create(
				{
					data: {
						qty: 1,
						request: {
							// @ts-expect-error -- connectOrCreate takes the target alone
							connectOrCreate: { where, create: { ...where } },
						},
					},
				},
				M,
			),
		).rejects.toMatchObject(
			strict('data.request.connectOrCreate.where', 'Request'),
		)
		await expect(
			// @ts-expect-error -- a cursor is the target alone
			Request.findMany({ cursor: where }, M),
		).rejects.toMatchObject(strict('cursor', 'Request'))
	})
})
