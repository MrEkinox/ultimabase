// An `exists` (D-246) and a count (D-438) over REST: read, filtered and
// sorted as a boolean and an integer, in no data input. An aggregate (D-440)
// as its value, `null` without one.
import { allow, defineModel, memory } from 'ultimabase'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { rest } from './index.ts'
import { at, call, M, qs, started } from './test/app.ts'

const Writer = defineModel({
	name: 'Writer',
	use: [rest()],
	fields: (f) => ({
		name: f.string({ unique: true }),
		notes: f.many(() => Note, { inverse: 'writer' }),
		hasPinned: f.exists(() => Note, { from: 'notes' }),
		pinnedCount: f.count(() => Note, { from: 'notes' }),
		words: f.sum(() => Note, { from: 'notes', field: 'words' }),
		meanWords: f.avg(() => Note, { from: 'notes', field: 'words' }),
		longest: f.max(() => Note, { from: 'notes', field: 'words' }),
		firstTitle: f.min(() => Note, { from: 'notes', field: 'title' }),
		spent: f.sum(() => Note, { from: 'notes', field: 'price' }),
		lastNote: f.max(() => Note, { from: 'notes', field: 'createdAt' }),
		firstId: f.min(() => Note, { from: 'notes', field: 'id' }),
		meanPrice: f.avg(() => Note, { from: 'notes', field: 'price' }),
		topStatus: f.max(() => Note, { from: 'notes', field: 'status' }),
	}),
}).with({
	access: allow.public,
	relations: {
		hasPinned: { where: ({ where }) => where({ pinned: true }) },
		pinnedCount: { where: ({ where }) => where({ pinned: true }) },
	},
})

const Note = defineModel({
	name: 'Note',
	use: [rest()],
	fields: (f) => ({
		title: f.string(),
		pinned: f.boolean({ default: false }),
		words: f.number({ integer: true, optional: true }),
		price: f.decimal({ precision: 8, scale: 2, optional: true }),
		status: f.enumOf(['draft', 'done'], { optional: true }),
		writer: f.one(() => Writer),
	}),
}).with({ access: allow.public })

let running: Awaited<ReturnType<typeof started>>
beforeAll(async () => {
	running = await started({}, memory(), [], [Writer, Note])
	const notes = {
		Ada: [
			{ title: 'Top', pinned: true, words: 10, price: '1.50' },
			{ title: 'Other', words: 4, price: '2.25' },
		],
		Bob: [{ title: 'Draft' }],
		Cy: [
			{ title: 'One', pinned: true },
			{ title: 'Two', pinned: true },
		],
	}
	for (const [name, create] of Object.entries(notes)) {
		await Writer.create({ data: { name, notes: { create } } }, M)
	}
})
afterAll(async () => running.app.stop())

const nodes = async (params: Record<string, unknown>): Promise<unknown> => {
	const { body } = await call(
		running.url,
		'GET',
		`/api/writers${qs({ orderBy: { name: 'asc' }, ...params })}`,
	)
	const edges = at(body, 'edges')
	return Array.isArray(edges) ? edges.map((edge) => at(edge, 'node')) : edges
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })
const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] })

const names = async (params: Record<string, unknown>): Promise<string> => {
	const found = await nodes({ select: { name: true }, ...params })
	return Array.isArray(found) ? found.map((row) => at(row, 'name')).join() : ''
}

describe('an exists and a count over REST', () => {
	it('are read by select and include', async () => {
		const select = { name: true, hasPinned: true, pinnedCount: true }
		expect(await nodes({ select })).toStrictEqual([
			{ name: 'Ada', hasPinned: true, pinnedCount: 1 },
			{ name: 'Bob', hasPinned: false, pinnedCount: 0 },
			{ name: 'Cy', hasPinned: true, pinnedCount: 2 },
		])
		const included = await nodes({
			include: { hasPinned: true, pinnedCount: true },
		})
		expect(at(included, 0, 'hasPinned')).toBe(true)
		expect(at(included, 1, 'hasPinned')).toBe(false)
		expect(at(included, 2, 'pinnedCount')).toBe(2)
	})

	it('filter on a boolean and an integer', async () => {
		expect(await names({ where: { hasPinned: true } })).toBe('Ada,Cy')
		expect(await names({ where: { hasPinned: false } })).toBe('Bob')
		const where = { pinnedCount: { gte: 1, notIn: [2] } }
		expect(await names({ where })).toBe('Ada')
	})

	it('sort by their value', async () => {
		const orderBy = [{ hasPinned: 'asc' }, { pinnedCount: 'desc' }]
		expect(await names({ orderBy })).toBe('Bob,Cy,Ada')
	})

	it('are a boolean and an integer in OpenAPI, in no data input', async () => {
		const { body } = await call(running.url, 'GET', '/api/openapi.json')
		const schema = (name: string) => at(body, 'components', 'schemas', name)
		const keys = (name: string) =>
			Object.keys(at(schema(name), 'properties') ?? {})
		for (const name of ['WriterCreateInput', 'WriterUpdateInput']) {
			expect(keys(name)).toContain('notes')
			expect(keys(name)).not.toContain('hasPinned')
			expect(keys(name)).not.toContain('pinnedCount')
		}
		const property = (name: string, field: string) =>
			at(schema(name), 'properties', field)
		const boolean = { type: 'boolean' }
		for (const name of ['Writer', 'WriterWhereInput', 'WriterInclude']) {
			expect(property(name, 'hasPinned')).toEqual(boolean)
		}
		expect(property('WriterSelect', 'hasPinned')).toEqual(boolean)
		expect(property('Writer', 'pinnedCount')).toEqual({
			type: 'integer',
			format: 'int32',
		})
		expect(property('WriterWhereInput', 'pinnedCount')).toEqual(
			ref('IntFilter'),
		)
		expect(property('WriterSelect', 'pinnedCount')).toEqual(boolean)
		expect(property('WriterInclude', 'pinnedCount')).toEqual(boolean)
		expect(property('WriterOrderByInput', 'notes')).toEqual(
			ref('CountOrderByInput'),
		)
		for (const field of ['hasPinned', 'pinnedCount']) {
			expect(property('WriterOrderByInput', field)).toEqual(ref('SortOrder'))
		}
	})
})

describe('an aggregate over REST', () => {
	it('is read as its value, null with no value', async () => {
		const select = {
			name: true,
			words: true,
			meanWords: true,
			longest: true,
			firstTitle: true,
			spent: true,
		}
		expect(await nodes({ select })).toStrictEqual([
			{
				name: 'Ada',
				words: 14,
				meanWords: 7,
				longest: 10,
				firstTitle: 'Other',
				spent: '3.75',
			},
			{
				name: 'Bob',
				words: null,
				meanWords: null,
				longest: null,
				firstTitle: 'Draft',
				spent: null,
			},
			{
				name: 'Cy',
				words: null,
				meanWords: null,
				longest: null,
				firstTitle: 'One',
				spent: null,
			},
		])
		const dated = await nodes({ include: { lastNote: true } })
		expect(at(dated, 0, 'lastNote')).toMatch(/^\d{4}-/u)
	})

	it('filters and sorts as its value', async () => {
		expect(await names({ where: { words: { gt: 10 } } })).toBe('Ada')
		const where = { firstTitle: { startsWith: 'On' } }
		expect(await names({ where })).toBe('Cy')
		expect(await names({ where: { spent: { gte: '3' } } })).toBe('Ada')
		expect(await names({ where: { longest: null } })).toBe('Bob,Cy')
		const since = { lastNote: { gt: '2000-01-01T00:00:00.000Z' } }
		expect(await names({ where: since })).toBe('Ada,Bob,Cy')
		expect(await names({ orderBy: { firstTitle: 'desc' } })).toBe('Ada,Cy,Bob')
	})

	it('is its value in OpenAPI, null with no value', async () => {
		const { body } = await call(running.url, 'GET', '/api/openapi.json')
		const property = (name: string, field: string) =>
			at(body, 'components', 'schemas', name, 'properties', field)
		expect(property('Writer', 'words')).toEqual(nullable({ type: 'number' }))
		expect(property('Writer', 'longest')).toEqual(
			nullable({ type: 'integer', format: 'int32' }),
		)
		expect(property('Writer', 'firstId')).toEqual(nullable({ type: 'string' }))
		// A decimal's average is a number, not a decimal's string.
		expect(property('Writer', 'meanPrice')).toEqual(
			nullable({ type: 'number' }),
		)
		expect(property('Writer', 'lastNote')).toEqual(
			nullable({ type: 'string', format: 'date-time' }),
		)
		const filters = {
			words: 'FloatFilter',
			meanWords: 'FloatFilter',
			longest: 'IntFilter',
			firstTitle: 'StringFilter',
			spent: 'DecimalFilter',
			lastNote: 'DateTimeFilter',
			firstId: 'IDFilter',
			meanPrice: 'FloatFilter',
			topStatus: 'NoteStatusFilter',
		}
		for (const [field, filter] of Object.entries(filters)) {
			expect(property('WriterWhereInput', field)).toEqual(ref(filter))
		}
		expect(property('WriterOrderByInput', 'words')).toEqual(ref('SortOrder'))
		expect(property('WriterSelect', 'words')).toEqual({ type: 'boolean' })
		expect(property('WriterCreateInput', 'words')).toBeUndefined()
	})
})
