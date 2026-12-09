// An `exists` (D-246) and a count (D-438) over GraphQL: a `Boolean!` and an
// `Int!` with no arguments, a `Boolean` and an `IntFilter` in `where`, a
// `SortOrder` in `orderBy`, in no data input. An aggregate (D-440) is its
// value's nullable type, and filters as it.
import type { GraphQLSchema } from 'graphql'
import { isInputObjectType, isObjectType, printType } from 'graphql'
import { allow, defineFunction, defineModel, memory } from 'ultimabase'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { graphql } from './index.ts'
import { M, post, started } from './test/app.ts'

const Writer = defineModel({
	name: 'Writer',
	use: [graphql()],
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
	}),
}).with({
	access: allow.public,
	relations: {
		hasPinned: { where: ({ where }) => where({ pinned: true }) },
		pinnedCount: { where: ({ where }) => where({ pinned: true }) },
		words: { where: ({ where }) => where({}) },
		meanWords: { where: ({ where }) => where({}) },
		longest: { where: ({ where }) => where({}) },
		firstTitle: { where: ({ where }) => where({}) },
		spent: { where: ({ where }) => where({}) },
		lastNote: { where: ({ where }) => where({}) },
		firstId: { where: ({ where }) => where({}) },
	},
})

const Note = defineModel({
	name: 'Note',
	use: [graphql()],
	fields: (f) => ({
		title: f.string(),
		pinned: f.boolean({ default: false }),
		words: f.number({ integer: true, optional: true }),
		price: f.decimal({ precision: 8, scale: 2, optional: true }),
		writer: f.one(() => Writer),
	}),
}).with({ access: allow.public })

// Regression (#210): `run` reads no exists, so the output re-reads it.
const firstWriter = defineFunction({
	name: 'firstWriter',
	query: true,
	output: Writer,
	run: async () => Writer.findFirstOrThrow({ orderBy: { name: 'asc' } }, M),
}).with({ access: allow.public })

// A row no caller reads: its views are empty, `false` and `0`.
const epoch = new Date(0)
const ghostWriter = defineFunction({
	name: 'ghostWriter',
	query: true,
	output: Writer,
	run: () => ({
		id: 'gone',
		name: 'Ghost',
		createdAt: epoch,
		updatedAt: epoch,
	}),
}).with({ access: allow.public })

let schema: GraphQLSchema | undefined
let running: Awaited<ReturnType<typeof started>>
beforeAll(async () => {
	running = await started(
		{
			// A view's value is one per row, no list of `take` rows (D-107).
			maxRows: 20,
			extend: (generated) => {
				schema = generated
				return generated
			},
		},
		memory(),
		[],
		[firstWriter, ghostWriter],
		[Writer, Note],
	)
	await Writer.create(
		{
			data: {
				name: 'Ada',
				notes: {
					create: [
						{ title: 'Top', pinned: true, words: 10, price: '1.50' },
						{ title: 'Other', words: 4, price: '2.25' },
					],
				},
			},
		},
		M,
	)
	await Writer.create(
		{ data: { name: 'Bob', notes: { create: [{ title: 'Draft' }] } } },
		M,
	)
	const pinned = Array.from({ length: 2 }, (_, at) => ({
		title: `Pin ${at}`,
		pinned: true,
	}))
	await Writer.create({ data: { name: 'Cy', notes: { create: pinned } } }, M)
})
afterAll(async () => running.app.stop())

const keysOf = (name: string): string[] => {
	const type = schema?.getType(name)
	return isInputObjectType(type) ? Object.keys(type.getFields()) : []
}

const read = async (
	args: string,
	fields = 'hasPinned pinnedCount',
): Promise<unknown> =>
	post(
		`${running.url}/graphql`,
		`{ writers(first: 3, ${args}) { edges { node { name ${fields} } } } }`,
	)

const names = async (where: string, orderBy = '{ name: asc }') => {
	const found = await read(`where: ${where}, orderBy: ${orderBy}`)
	return JSON.stringify(found)
		.match(/Ada|Bob|Cy/gu)
		?.join()
}

describe('an exists over GraphQL', () => {
	it('is a Boolean! with no arguments', async () => {
		const writer = schema?.getType('Writer')
		const field = isObjectType(writer)
			? writer.getFields()['hasPinned']
			: undefined
		expect(field?.args).toEqual([])
		expect(isObjectType(writer) && printType(writer)).toContain(
			'hasPinned: Boolean!\n  pinnedCount: Int!\n',
		)
		expect(await read('orderBy: { name: asc }')).toStrictEqual({
			data: {
				writers: {
					edges: [
						{ node: { name: 'Ada', hasPinned: true, pinnedCount: 1 } },
						{ node: { name: 'Bob', hasPinned: false, pinnedCount: 0 } },
						{ node: { name: 'Cy', hasPinned: true, pinnedCount: 2 } },
					],
				},
			},
		})
	})

	it('filters on a Boolean and an Int', async () => {
		expect(await names('{ hasPinned: true }')).toBe('Ada,Cy')
		expect(await names('{ hasPinned: false }')).toBe('Bob')
		expect(await names('{ pinnedCount: { gte: 1, notIn: [2] } }')).toBe('Ada')
		const where = schema?.getType('WriterWhereInput')
		expect(isInputObjectType(where) && printType(where)).toContain(
			'hasPinned: Boolean\n  pinnedCount: IntFilter\n',
		)
	})

	it('sorts by its value', async () => {
		const order = '[{ hasPinned: asc }, { pinnedCount: desc }]'
		expect(await names('{}', order)).toBe('Bob,Cy,Ada')
		const type = schema?.getType('WriterOrderByInput')
		expect(isInputObjectType(type) && printType(type)).toContain(
			'notes: CountOrderByInput\n  hasPinned: SortOrder\n  pinnedCount: SortOrder\n',
		)
	})

	it('is in no data input', () => {
		for (const name of ['WriterCreateInput', 'WriterUpdateInput']) {
			expect(keysOf(name)).toContain('notes')
			expect(keysOf(name)).not.toContain('hasPinned')
			expect(keysOf(name)).not.toContain('pinnedCount')
		}
	})

	it('is re-read in a function output', async () => {
		expect(
			await post(
				`${running.url}/graphql`,
				'{ firstWriter { name hasPinned pinnedCount } }',
			),
		).toStrictEqual({
			data: { firstWriter: { name: 'Ada', hasPinned: true, pinnedCount: 1 } },
		})
		expect(
			await post(
				`${running.url}/graphql`,
				'{ ghostWriter { name hasPinned pinnedCount } }',
			),
		).toStrictEqual({
			data: {
				ghostWriter: { name: 'Ghost', hasPinned: false, pinnedCount: 0 },
			},
		})
	})
})

const aggregates = 'words meanWords longest firstTitle spent'

describe('an aggregate over GraphQL', () => {
	it("is its value's nullable type, null with no value", async () => {
		const writer = schema?.getType('Writer')
		expect(isObjectType(writer) && printType(writer)).toContain(
			'  words: Float\n  meanWords: Float\n  longest: Int\n  firstTitle: String\n  spent: Decimal\n  lastNote: DateTime\n  firstId: ID\n',
		)
		const found = await read(`orderBy: { name: asc }`, aggregates)
		expect(found).toStrictEqual({
			data: {
				writers: {
					edges: [
						{
							node: {
								name: 'Ada',
								words: 14,
								meanWords: 7,
								longest: 10,
								firstTitle: 'Other',
								spent: '3.75',
							},
						},
						{
							node: {
								name: 'Bob',
								words: null,
								meanWords: null,
								longest: null,
								firstTitle: 'Draft',
								spent: null,
							},
						},
						{
							node: {
								name: 'Cy',
								words: null,
								meanWords: null,
								longest: null,
								firstTitle: 'Pin 0',
								spent: null,
							},
						},
					],
				},
			},
		})
		const dated = await read('orderBy: { name: asc }', 'lastNote firstId')
		expect(JSON.stringify(dated)).toMatch(/"lastNote":"\d{4}-/u)
	})

	it('filters as its value', async () => {
		const where = schema?.getType('WriterWhereInput')
		expect(isInputObjectType(where) && printType(where)).toContain(
			'  words: FloatFilter\n  meanWords: FloatFilter\n  longest: IntFilter\n  firstTitle: StringFilter\n  spent: DecimalFilter\n  lastNote: DateTimeFilter\n  firstId: IDFilter\n',
		)
		expect(await names('{ words: { gt: 10 } }')).toBe('Ada')
		expect(await names('{ firstTitle: { startsWith: "P" } }')).toBe('Cy')
		expect(await names('{ spent: { gte: "3" } }')).toBe('Ada')
		expect(await names('{ longest: { equals: null } }')).toBe('Bob,Cy')
		// A date operand is a `Date`, kept whole on its way to the kernel.
		const after = '{ lastNote: { gt: "2000-01-01T00:00:00Z" } }'
		expect(await names(after)).toBe('Ada,Bob,Cy')
	})

	it('sorts by its value', async () => {
		expect(await names('{}', '{ firstTitle: desc }')).toBe('Cy,Ada,Bob')
		const type = schema?.getType('WriterOrderByInput')
		expect(isInputObjectType(type) && printType(type)).toContain(
			'  words: SortOrder\n',
		)
	})

	it('is in no data input, and re-read in a function output', async () => {
		for (const name of ['WriterCreateInput', 'WriterUpdateInput']) {
			expect(keysOf(name)).not.toContain('words')
		}
		const query = '{ firstWriter { words } ghostWriter { words firstTitle } }'
		expect(await post(`${running.url}/graphql`, query)).toStrictEqual({
			data: {
				firstWriter: { words: 14 },
				ghostWriter: { words: null, firstTitle: null },
			},
		})
	})
})
