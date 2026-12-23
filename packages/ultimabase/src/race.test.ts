// A create that fails on the unique index its `where` names is undone and
// runs once more (D-417). Two connections race in
// unique-race.postgres.test.ts; here a hook makes the row inside the run,
// so the undo shows: the run that comes again finds no row and creates it.
import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BeginOptions } from './index.ts'
import {
	defineApp,
	defineModel,
	definePlugin,
	master,
	memory,
	transaction,
} from './index.ts'

const M = { as: master }
const log: string[] = []
/** Run by the next `beforeCreate` of a tag, once. */
let collide: (() => Promise<void>) | undefined

const Tag = defineModel({
	name: 'Tag',
	fields: (f) => ({
		slug: f.string({ unique: true }),
		code: f.string({ unique: true }),
		uses: f.number({ integer: true, default: 0 }),
	}),
}).with({
	hooks: {
		beforeCreate: async () => {
			const run = collide
			collide = undefined
			await run?.()
		},
		afterCreateCommit: ({ record }) => {
			log.push(`created ${record.code}`)
		},
	},
})

const Note = defineModel({
	name: 'Note',
	fields: (f) => ({ text: f.string(), tag: f.one(() => Tag) }),
})

const Mark = defineModel({
	name: 'Mark',
	fields: (f) => ({
		text: f.string({ optional: true }),
		tag: f.one(() => Tag, { optional: true }),
		about: f.oneOf({ tag: () => Tag, note: () => Note }, { optional: true }),
	}),
})

/** A post's `afterCreate` upserts the tag `h`. */
const Post = defineModel({
	name: 'Post',
	fields: (f) => ({ text: f.string() }),
}).with({
	hooks: {
		afterCreate: async () => {
			await Tag.upsert(upserted('h'), M)
		},
	},
})

/** Its upsert reads its row first, for `beforeUpdate`: the read begins the transaction. */
const Slot = defineModel({
	name: 'Slot',
	fields: (f) => ({ slug: f.string({ unique: true }) }),
}).with({
	hooks: {
		beforeCreate: async () => {
			const run = collide
			collide = undefined
			await run?.()
		},
		beforeUpdate: () => undefined,
	},
})

/** A shelf holds two books at most (D-242). */
const Shelf = defineModel({
	name: 'Shelf',
	fields: (f) => ({
		books: f.many(() => Book, { inverse: 'shelf', size: { max: 2 } }),
	}),
})

const Book = defineModel({
	name: 'Book',
	fields: (f) => ({
		slug: f.string({ unique: true }),
		shelf: f.one(() => Shelf),
	}),
}).with({
	hooks: {
		beforeCreate: async () => {
			const run = collide
			collide = undefined
			await run?.()
		},
	},
})

/** The ids of the tags the change feed gave as inserted. */
const inserted: string[] = []
const feed = definePlugin({
	name: 'feed',
	manifest: {
		name: 'feed',
		version: '1.0.0',
		peerDependencies: { ultimabase: '*' },
	},
	changed: (changes) => {
		for (const change of changes) {
			if (change.kind === 'insert' && change.model === 'Tag') {
				inserted.push(...(change.ids ?? []))
			}
		}
	},
})

const upserted = (slug: string, code = slug) => ({
	where: { slug },
	create: { slug, code },
	update: { uses: { increment: 1 } },
})

/** A tag `slug` made inside the run, then a create that fails on it. */
const taken = (slug: string) => async () => {
	await Tag.create({ data: { slug, code: 'other' } }, M)
	await Tag.create({ data: { slug, code: 'third' } }, M)
}

const codes = async () =>
	(await Tag.findMany({ orderBy: { code: 'asc' } }, M)).map((tag) => tag.code)

describe('a create that races on its unique index (D-417)', () => {
	let app: ReturnType<typeof defineApp>
	beforeEach(async () => {
		log.length = 0
		inserted.length = 0
		collide = undefined
		const plugins = [feed.plugin()]
		const models = [Tag, Note, Mark, Post]
		app = defineApp({ database: memory(), models, plugins })
		await app.start()
	})
	afterEach(async () => app.stop())

	it("undoes an upsert's create to a savepoint and runs the upsert once more", async () => {
		await transaction(async () => {
			await Tag.create({ data: { slug: 'a', code: 'a' } }, M)
			collide = taken('b')
			await Tag.upsert(upserted('b'), M)
			await Tag.create({ data: { slug: 'c', code: 'c' } }, M)
		})
		expect(await codes()).toStrictEqual(['a', 'b', 'c'])
		// The undone row's commit hook never runs, nor its change.
		expect(log).toStrictEqual(['created a', 'created b', 'created c'])
		await setImmediate()
		expect(inserted).toHaveLength(3)
	})

	it('rolls back the transaction a raced connectOrCreate began, and runs it once more', async () => {
		collide = taken('n')
		const { where, create } = upserted('n')
		const tag = { connectOrCreate: { where, create } }
		const note = await Note.create(
			{
				data: { text: 'x', tag },
				include: { tag: { select: { code: true } } },
			},
			M,
		)
		expect(note.tag).toStrictEqual({ code: 'n' })
		expect(await codes()).toStrictEqual(['n'])
		expect(log).toStrictEqual(['created n'])
	})

	it.each([
		['of a oneOf', { about: 'tag' }],
		['beside an undefined value', { tag: true, text: undefined }],
	] as const)('runs a raced connectOrCreate once more %s', async (_, how) => {
		collide = taken('n')
		const { where, create } = upserted('n')
		const connectOrCreate = { where, create }
		const data =
			'about' in how
				? { about: { connectOrCreate: { tag: connectOrCreate } } }
				: { tag: { connectOrCreate }, text: how.text }
		await Mark.create({ data }, M)
		expect(await Mark.count({}, M)).toBe(1)
		expect(await codes()).toStrictEqual(['n'])
		expect(log).toStrictEqual(['created n'])
	})

	it("keeps the write whose hook's upsert raced, and runs only the upsert once more (D-428)", async () => {
		collide = taken('h')
		const post = await Post.create({ data: { text: 'kept' } }, M)
		const posts = await Post.findMany({}, M)
		expect(posts.map((each) => each.id)).toStrictEqual([post.id])
		expect(await codes()).toStrictEqual(['h'])
		expect(log).toStrictEqual(['created h'])
	})

	it("takes a savepoint for a hook's raced upsert, none for a statement's own", async () => {
		await app.stop()
		const base = memory()
		let savepoints = 0
		const database = {
			...base,
			begin: async (options?: BeginOptions) => {
				const tx = await base.begin(options)
				return {
					...tx,
					savepoint: async <R>(run: () => Promise<R>) => {
						savepoints += 1
						return tx.savepoint?.(run) ?? run()
					},
				}
			},
		}
		app = defineApp({ database, models: [Tag, Note, Post, Slot] })
		await app.start()
		collide = async () => {
			await Slot.create({ data: { slug: 'b' } }, M)
			await Slot.create({ data: { slug: 'b' } }, M)
		}
		const slot = { where: { slug: 'b' }, create: { slug: 'b' }, update: {} }
		await Slot.upsert(slot, M)
		expect(await Slot.count({}, M)).toBe(1)
		expect(savepoints).toBe(0)
		collide = taken('h')
		await Post.create({ data: { text: 'kept' } }, M)
		expect(savepoints).toBe(1)
	})

	it('runs a serializable transaction again when its create raced', async () => {
		const serializable = { isolation: 'serializable' } as const
		let attempts = 0
		await transaction(async () => {
			attempts += 1
			await Tag.create({ data: { slug: 'a', code: 'a' } }, M)
			collide = attempts === 1 ? taken('b') : undefined
			await Tag.upsert(upserted('b'), M)
		}, serializable)
		// Not rolled back alone: the write before it would go with it.
		expect(await codes()).toStrictEqual(['a', 'b'])
		expect(attempts).toBe(2)
	})

	it('keeps the violation when the serializable transaction races again', async () => {
		// Each attempt's create collides once more.
		const always = async () => {
			try {
				await taken('b')()
			} finally {
				collide = always
			}
		}
		collide = always
		const serializable = { isolation: 'serializable' } as const
		await expect(
			transaction(async () => Tag.upsert(upserted('b'), M), serializable),
		).rejects.toMatchObject({ code: 'UNIQUE_VIOLATION' })
	})

	it('keeps the violation past 64 savepoints in a transaction', async () => {
		const outcome = transaction(async () => {
			for (let index = 0; index < 64; index += 1) {
				await Tag.upsert(upserted(`s${index}`), M)
			}
			collide = taken('b')
			await Tag.upsert(upserted('b'), M)
		})
		await expect(outcome).rejects.toMatchObject({ code: 'UNIQUE_VIOLATION' })
	})

	it('keeps the violation on an adapter without savepoints', async () => {
		await app.stop()
		const base = memory()
		const database = {
			...base,
			begin: async (options?: BeginOptions) => {
				const tx = { ...(await base.begin(options)) }
				delete tx.savepoint
				return tx
			},
		}
		app = defineApp({ database, models: [Tag, Note] })
		await app.start()
		const outcome = transaction(async () => {
			collide = taken('b')
			await Tag.upsert(upserted('b'), M)
		})
		await expect(outcome).rejects.toMatchObject({ code: 'UNIQUE_VIOLATION' })
	})

	it('keeps the violation of another unique index', async () => {
		collide = async () => {
			await Tag.create({ data: { slug: 'x', code: 'b' } }, M)
		}
		await expect(Tag.upsert(upserted('b'), M)).rejects.toMatchObject({
			code: 'UNIQUE_VIOLATION',
			details: { model: 'Tag', fields: ['code'] },
		})
		expect(await codes()).toStrictEqual([])
	})

	it('keeps the violation when a query of the transaction runs beside the create', async () => {
		const gate = Promise.withResolvers<void>()
		collide = async () => {
			await Tag.create({ data: { slug: 'b', code: 'other' } }, M)
			gate.resolve()
			// The count runs now, beside the create.
			await setImmediate()
		}
		const beside = async () => {
			await gate.promise
			return Tag.count({}, M)
		}
		await expect(
			transaction(async () =>
				Promise.all([Tag.upsert(upserted('b'), M), beside()]),
			),
		).rejects.toMatchObject({ code: 'UNIQUE_VIOLATION' })
		expect(await codes()).toStrictEqual([])
	})
	it('locks the bounded parent again in the run that comes again', async () => {
		await app.stop()
		const base = memory()
		/** The shelf locks of each transaction that committed. */
		const committed: number[] = []
		const database = {
			...base,
			begin: async (options?: BeginOptions) => {
				const tx = await base.begin(options)
				let locks = 0
				return {
					...tx,
					find: async (read: Parameters<typeof tx.find>[0]) => {
						if (read.model === 'Shelf' && read.lock === 'update') locks += 1
						return tx.find(read)
					},
					commit: async () => {
						committed.push(locks)
						return tx.commit()
					},
				}
			},
		}
		app = defineApp({ database, models: [Tag, Note, Shelf, Book] })
		await app.start()
		const { id } = await Shelf.create({ data: {} }, M)
		const book = { slug: 'b', shelf: { connect: { id } } }
		const race = async () => {
			collide = async () => {
				await Book.create({ data: book }, M)
				await Book.create({ data: book }, M)
			}
			await Book.upsert({ where: { slug: 'b' }, create: book, update: {} }, M)
		}
		committed.length = 0
		// The statement's own transaction rolls back whole: its rerun locks.
		await race()
		expect(committed).toStrictEqual([1])
		await Book.delete({ where: { slug: 'b' } }, M)
		committed.length = 0
		// The savepoint's lock goes with it: the rerun locks once more.
		await transaction(race)
		expect(committed).toStrictEqual([2])
		await Book.delete({ where: { slug: 'b' } }, M)
		// A parent a write touched before the race is still checked at commit.
		const full = await Shelf.create({ data: {} }, M)
		const into = { shelf: { connect: { id: full.id } } }
		for (const slug of ['c1', 'c2']) {
			await Book.create({ data: { slug, ...into } }, M)
		}
		const over = transaction(async () => {
			await Book.create({ data: { slug: 'c3', ...into } }, M)
			await race()
		})
		await expect(over).rejects.toMatchObject({
			code: 'RELATION_SIZE',
			details: { id: full.id, size: 3 },
		})
	})
})
