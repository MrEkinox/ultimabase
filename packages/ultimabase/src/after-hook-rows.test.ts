// The rows the `after*` hooks of many writes get (D-329): read a few at a
// time while no hook writes, and alone after a write, so a hook sees what an
// earlier hook wrote.
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Read } from './index.ts'
import { defineApp, defineModel, master, memory } from './index.ts'
import { query } from './engine.ts'
import { joining } from './transaction.ts'

const M = { as: master }
const seen: { title: string; note: string | null }[] = []
const reads: Read[] = []
/** What the hook on `a` does to `b`. */
let touch: 'update' | 'delete' | undefined

const Note = defineModel({
	name: 'Note',
	fields: (f) => ({
		title: f.string(),
		note: f.string({ optional: true }),
		pins: f.many(() => Pin, { inverse: 'note' }),
	}),
}).with({
	hooks: {
		afterCreate: async ({ record }) => {
			seen.push({ title: record.title, note: record.note })
			if (record.title !== 'a' || touch === undefined) return
			const where = { title: { equals: 'b' } }
			if (touch === 'delete') {
				await query('Note', 'deleteMany', { where }, M)
			} else {
				await query('Note', 'updateMany', { where, data: { note: 'b' } }, M)
			}
		},
		afterUpdate: ({ record }) => {
			seen.push({ title: record.title, note: record.note })
		},
	},
})

const Pin = defineModel({
	name: 'Pin',
	fields: (f) => ({
		label: f.string(),
		note: f.one(() => Note, { optional: true }),
	}),
}).with({
	hooks: {
		afterCreate: ({ record }) => {
			seen.push({ title: record.label, note: null })
		},
	},
})

/** What the commit hooks of `Mark` and `Stamp` got. */
const committed: unknown[] = []

const Mark = defineModel({
	name: 'Mark',
	fields: (f) => ({ label: f.string() }),
}).with({
	hooks: {
		afterCreateCommit: ({ record }) => {
			committed.push(record.label)
		},
	},
})

const Stamp = defineModel({
	name: 'Stamp',
	fields: (f) => ({ note: f.one(() => Note, { optional: true }) }),
}).with({
	hooks: {
		afterCreateCommit: ({ record }) => {
			committed.push(record.note)
		},
	},
})

/** Its `afterUpdate` changes the row the caller gets. */
const Edit = defineModel({
	name: 'Edit',
	fields: (f) => ({ text: f.string() }),
}).with({
	hooks: {
		afterUpdate: async ({ record }) => {
			if (record.text.endsWith('!')) return
			const where = { id: { equals: record.id } }
			const data = { text: `${record.text}!` }
			await query('Edit', 'updateMany', { where, data }, M)
		},
	},
})

/** A model with no key, which the hooks of `Log` and `Tag` write. */
const Trace = defineModel({
	name: 'Trace',
	fields: (f) => ({ text: f.string() }),
})

/** What the hook of `Log` does besides writing a `Trace`. */
let own: 'sql' | undefined

const Log = defineModel({
	name: 'Log',
	fields: (f) => ({ text: f.string() }),
}).with({
	hooks: {
		afterCreate: async ({ record }) => {
			await query('Trace', 'create', { data: { text: record.text } }, M)
			if (own === 'sql') await joining(database, async () => undefined)
		},
	},
})

const Tag = defineModel({
	name: 'Tag',
	fields: (f) => ({ note: f.one(() => Note) }),
}).with({
	hooks: {
		afterCreate: async ({ record }) => {
			const where = { id: { equals: record.note.id } }
			await query('Note', 'updateMany', { where, data: { note: 't' } }, M)
		},
	},
})

let app: ReturnType<typeof defineApp>
let database: ReturnType<typeof memory>

beforeEach(async () => {
	seen.length = 0
	reads.length = 0
	committed.length = 0
	touch = undefined
	own = undefined
	database = memory()
	const begin = database.begin.bind(database)
	database.begin = async (options) => {
		const tx = await begin(options)
		const find = tx.find.bind(tx)
		tx.find = async (read) => {
			reads.push(read)
			return find(read)
		}
		return tx
	}
	app = defineApp({
		database,
		models: [Note, Pin, Mark, Stamp, Trace, Log, Tag, Edit],
	})
	await app.start()
})
afterEach(async () => {
	await app.stop()
})

const titles = (count: number): { title: string }[] =>
	Array.from({ length: count }, (_, at) => ({ title: `${at}` }))

it('gives many after hooks the rows the write returns', async () => {
	await Note.createMany({ data: titles(100) }, M)
	expect(seen.map(({ title }) => title)).toEqual(
		titles(100).map(({ title }) => title),
	)
	// The write returned them (D-491).
	expect(reads).toHaveLength(0)
	seen.length = 0
	await Note.updateMany({ data: { note: 'n' } }, M)
	expect(seen).toHaveLength(100)
	expect(seen.every(({ note }) => note === 'n')).toBe(true)
	// The rows to update.
	expect(reads).toHaveLength(1)
})

it('reads the rows of more than 1000 after hooks a few at a time', async () => {
	await Note.createMany({ data: titles(1001) }, M)
	expect(seen).toHaveLength(1001)
	// 1, 2, 4, … 256, 490 rows.
	expect(reads).toHaveLength(10)
	reads.length = 0
	seen.length = 0
	await Note.updateMany({ data: { note: 'n' } }, M)
	expect(seen.filter(({ note }) => note === 'n')).toHaveLength(1001)
	// The rows to update, then the same ten reads.
	expect(reads).toHaveLength(11)
})

it('reads many rows again for the caller only when they may differ (D-491)', async () => {
	const data = [{ title: 'a' }, { title: 'b' }]
	const made = await Note.createManyAndReturn({ data }, M)
	expect(made.map(({ title }) => title)).toEqual(['a', 'b'])
	expect(reads).toHaveLength(0)
	const changed = await Note.updateManyAndReturn({ data: { note: 'n' } }, M)
	expect(changed.map(({ note }) => note)).toEqual(['n', 'n'])
	expect(reads).toHaveLength(1)
	reads.length = 0
	const [first] = made
	const id = first?.id ?? ''
	await Pin.create({ data: { label: 'x', note: { connect: { id } } } }, M)
	const where = { id: { equals: id } }
	const include = { _count: true } as const
	const counted = await Note.updateManyAndReturn(
		{ where, data: { note: 'm' }, include },
		M,
	)
	expect(counted.map(({ _count }) => _count)).toEqual([{ pins: 1 }])
	const tags = await Tag.createManyAndReturn(
		{ data: [{ note: { connect: { id } } }], include: { note: true } },
		M,
	)
	expect(tags.map(({ note }) => note?.title)).toEqual(['a'])
})

it('gives the caller of many rows what a hook changed (D-491)', async () => {
	touch = 'update'
	const data = [{ title: 'a' }, { title: 'b' }]
	const made = await Note.createManyAndReturn({ data }, M)
	expect(made.map(({ note }) => note)).toEqual([null, 'b'])
	const kept = await Edit.createManyAndReturn({ data: [{ text: 'x' }] }, M)
	expect(kept.map(({ text }) => text)).toEqual(['x'])
	const edited = await Edit.updateManyAndReturn({ data: { text: 'y' } }, M)
	expect(edited.map(({ text }) => text)).toEqual(['y!'])
})

it('shows a hook what an earlier hook wrote', async () => {
	touch = 'update'
	await Note.createMany({ data: [{ title: 'a' }, { title: 'b' }] }, M)
	expect(seen).toEqual([
		{ title: 'a', note: null },
		// The update's own `afterUpdate`, then `b`'s `afterCreate`.
		{ title: 'b', note: 'b' },
		{ title: 'b', note: 'b' },
	])
})

it('fails as before when a hook deletes a later row', async () => {
	touch = 'delete'
	const data = [{ title: 'a' }, { title: 'b' }, { title: 'c' }]
	await expect(Note.createMany({ data }, M)).rejects.toThrow(
		/^Note [0-9a-f-]{36} was deleted before its after hooks\.$/,
	)
	expect(await Note.count({}, M)).toBe(0)
})

it('reads the rows of each model in a nested write', async () => {
	const pins = { create: [{ label: 'x' }, { label: 'y' }] }
	await Note.create({ data: { title: 'n', pins } }, M)
	expect(seen.map(({ title }) => title).toSorted()).toEqual(['n', 'x', 'y'])
})

it('gives a commit hook the row the write returns, when it is whole', async () => {
	await Mark.create({ data: { label: 'a' } }, M)
	expect(reads).toHaveLength(0)
	// A part of the row, or no stored key, is read for the hook (D-423).
	await Mark.create({ data: { label: 'b' }, select: { id: true } }, M)
	expect(reads).toHaveLength(1)
	const note = await Note.create({ data: { title: 'n' } }, M)
	reads.length = 0
	await Stamp.create({ data: { note: { connect: { id: note.id } } } }, M)
	expect(reads).toHaveLength(1)
	expect(committed).toEqual(['a', 'b', { id: note.id }])
})

it('keeps the rows read when a hook writes another model (D-426)', async () => {
	await Log.createMany(
		{ data: titles(7).map(({ title }) => ({ text: title })) },
		M,
	)
	expect(reads).toHaveLength(0)
	const log = await Log.create({ data: { text: 'x' } }, M)
	expect(log).toMatchObject({ text: 'x' })
	expect(reads).toHaveLength(0)
	expect(await Trace.count({}, M)).toBe(8)
})

it('keeps a row after a write to a model its key follows, not after an own statement (D-430)', async () => {
	const note = await Note.create({ data: { title: 'n' } }, M)
	reads.length = 0
	await Tag.create({ data: { note: { connect: { id: note.id } } } }, M)
	expect(reads.filter(({ model }) => model === 'Tag')).toHaveLength(0)
	reads.length = 0
	own = 'sql'
	await Log.create({ data: { text: 'y' } }, M)
	expect(reads.filter(({ model }) => model === 'Log')).toHaveLength(1)
})

it('reads a row again for a count its hook did not change', async () => {
	const pins = { create: [{ label: 'x' }, { label: 'y' }] }
	const data = { title: 'n', pins }
	const note = await Note.create({ data, include: { _count: true } }, M)
	expect(note._count).toEqual({ pins: 2 })
})
