// A view read as a value with no filter of its own reads the rows its
// `many` reads, that `many`'s filter included (D-441); one with a filter
// reads what that filter keeps of every row the link holds (D-151).
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineApp, defineModel, master, memory } from './index.ts'

const M = { as: master }

const Shelf = defineModel({
	name: 'Shelf',
	fields: (f) => ({
		name: f.string(),
		books: f.many(() => Book, { inverse: 'shelf' }),
		hasBook: f.exists(() => Book, { from: 'books' }),
		bookCount: f.count(() => Book, { from: 'books' }),
		pages: f.sum(() => Book, { from: 'books', field: 'pages' }),
		longest: f.max(() => Book, { from: 'books', field: 'pages' }),
		everyBook: f.count(() => Book, { from: 'books' }),
	}),
}).with({
	relations: {
		books: { where: ({ where }) => where({ deleted: false }) },
		everyBook: { where: () => true },
	},
})

const Book = defineModel({
	name: 'Book',
	fields: (f) => ({
		pages: f.number(),
		deleted: f.boolean({ default: false }),
		shelf: f.one(() => Shelf),
	}),
})

let app: ReturnType<typeof defineApp>

const books = (...pages: readonly (readonly [number, boolean])[]) => ({
	create: pages.map(([count, deleted]) => ({ pages: count, deleted })),
})

beforeEach(async () => {
	app = defineApp({ database: memory(), models: [Shelf, Book] })
	await app.start()
	const data = [
		{ name: 'Atlas', books: books([10, false], [50, true]) },
		{ name: 'Bard', books: books([7, true]) },
		{ name: 'Cove', books: books([3, false]) },
	]
	for (const each of data) await Shelf.create({ data: each }, M)
})

afterEach(async () => {
	await app.stop()
})

it('reads the rows its many reads, unless a filter of its own says', async () => {
	const select = {
		name: true,
		_count: { select: { books: true } },
		hasBook: true,
		bookCount: true,
		pages: true,
		longest: true,
		everyBook: true,
	} as const
	const rows = await Shelf.findMany({ orderBy: { name: 'asc' }, select }, M)
	expect(rows).toEqual([
		{
			name: 'Atlas',
			_count: { books: 1 },
			hasBook: true,
			bookCount: 1,
			pages: 10,
			longest: 10,
			everyBook: 2,
		},
		{
			name: 'Bard',
			_count: { books: 0 },
			hasBook: false,
			bookCount: 0,
			pages: null,
			longest: null,
			everyBook: 1,
		},
		{
			name: 'Cove',
			_count: { books: 1 },
			hasBook: true,
			bookCount: 1,
			pages: 3,
			longest: 3,
			everyBook: 1,
		},
	])
	const filtered = await Shelf.findMany(
		{ where: { longest: { gt: 20 } }, select: { name: true } },
		M,
	)
	expect(filtered).toEqual([])
	const sorted = await Shelf.findMany(
		{
			orderBy: [{ bookCount: 'desc' }, { name: 'asc' }],
			select: { name: true },
		},
		M,
	)
	expect(sorted.map(({ name }) => name)).toEqual(['Atlas', 'Cove', 'Bard'])
})
