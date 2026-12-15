// A field read rule on the caller alone (D-447): `allow.caller` alone or in
// an `anyOf` opens the field to the callers it allows, who then filter,
// sort and group on it; anyone else keeps the row-by-row rule of D-44.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { asUser } from '@ultimabase/testing'
import type { Caller, CallerRule } from './index.ts'
import {
	allOf,
	allow,
	anyOf,
	asMaster,
	defineApp,
	defineModel,
	memory,
} from './index.ts'

const eve = { as: asUser({ id: 'eve' }) }
const ada = { as: asUser({ id: 'ada' }) }
const bob = { as: asUser({ id: 'bob' }) }

let asked: unknown[] = []
const isEditor: CallerRule = (facts) => {
	asked.push(facts)
	const { caller } = facts
	return caller.kind === 'user' && caller.user.id === 'eve'
}
const author = ({ caller, record }: { caller: Caller; record: Row }) =>
	caller.kind === 'user' && caller.user.id === record.authorId
type Row = { readonly authorId: string }

const Note = defineModel({
	name: 'Note',
	fields: (f) => ({
		authorId: f.string(),
		body: f.string().with<{ authorId: string }>({
			access: { read: anyOf(author, allow.caller(isEditor)) },
		}),
		// Within `anyOf` within `anyOf`, as within `allOf`.
		deep: f.string({ default: 'd' }).with<{ authorId: string }>({
			access: { read: anyOf(anyOf(author, allow.caller(isEditor))) },
		}),
		both: f.string({ default: 'b' }).with<{ authorId: string }>({
			access: { read: allOf(author, allow.caller(isEditor)) },
		}),
		alone: f.string({ default: 'a' }).with({
			access: { read: allow.caller(isEditor) },
		}),
	}),
}).with({ access: allow.public })

// A rule answers `true` to open: a promise, from JavaScript, never does.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the test sends what the types refuse.
const later = (async () => true) as unknown as CallerRule
const Memo = defineModel({
	name: 'Memo',
	fields: (f) => ({
		text: f.string().with({ access: { read: allow.caller(later) } }),
	}),
}).with({ access: allow.public })

let app = defineApp({ database: memory(), models: [Note, Memo] })

beforeEach(async () => {
	app = defineApp({ database: memory(), models: [Note, Memo] })
	await app.start()
	const data = [
		{ authorId: 'ada', body: 'ada one' },
		{ authorId: 'ada', body: 'ada two' },
		{ authorId: 'bob', body: 'bob one' },
	]
	await Note.createMany({ data }, asMaster)
	asked = []
})
afterEach(async () => {
	await app.stop()
})

const code = async (run: () => Promise<unknown>): Promise<unknown> =>
	run().then(
		() => 'none',
		(error: unknown) => (error instanceof Error ? error.message : error),
	)

describe('allow.caller in an anyOf (D-447)', () => {
	it('lets an allowed caller read every row, filter and sort', async () => {
		const found = await Note.findMany(
			{ where: { body: { contains: 'one' } }, orderBy: [{ body: 'desc' }] },
			eve,
		)
		expect(found.map(({ body }) => body)).toEqual(['bob one', 'ada one'])
		const groups = await Note.groupBy(
			{ by: ['body'], where: { body: { startsWith: 'ada' } }, _count: true },
			eve,
		)
		expect(groups.map(({ body }) => body).toSorted()).toEqual([
			'ada one',
			'ada two',
		])
		// Run once per query, not per row, with the caller alone.
		asked = []
		const select = { body: true }
		await Note.findMany({ where: { body: { contains: 'o' } }, select }, eve)
		expect(asked).toEqual([{ caller: eve.as }])
	})

	it('keeps the row rule for anyone else', async () => {
		const rows = await Note.findMany({ orderBy: [{ id: 'asc' }] }, ada)
		expect(rows.map((row) => row.body)).toEqual([
			'ada one',
			'ada two',
			undefined,
		])
		expect(
			await code(async () =>
				Note.findMany({ where: { body: { contains: 'b' } } }, ada),
			),
		).toBe('where.body: Note.body has a read rule; only Master filters on it.')
		expect(
			await code(async () =>
				Note.findMany({ orderBy: [{ body: 'asc' }] }, bob),
			),
		).toBe(
			'orderBy.0.body: Note.body has a read rule; only Master sorts on it.',
		)
	})

	it('opens an anyOf within an anyOf, never an allOf', async () => {
		const deep = await Note.findMany({ where: { deep: { equals: 'd' } } }, eve)
		expect(deep).toHaveLength(3)
		expect(
			await code(async () =>
				Note.findMany({ where: { both: { equals: 'b' } } }, eve),
			),
		).toBe('where.both: Note.both has a read rule; only Master filters on it.')
	})
})

describe('allow.caller alone (D-447)', () => {
	it('opens the field to its callers and hides it from the others', async () => {
		const opened = await Note.findMany(
			{ where: { alone: { equals: 'a' } } },
			eve,
		)
		expect(opened.map(({ alone }) => alone)).toEqual(['a', 'a', 'a'])
		const rows = await Note.findMany({}, ada)
		expect(rows.map((row) => 'alone' in row)).toEqual([false, false, false])
		expect(
			await code(async () =>
				Note.count({ where: { alone: { equals: 'a' } } }, ada),
			),
		).toBe(
			'where.alone: Note.alone has a read rule; only Master filters on it.',
		)
	})
})

it('never opens a field to a rule that answers a promise (D-447)', async () => {
	await Memo.create({ data: { text: 'secret' } }, asMaster)
	expect(await code(async () => Memo.findMany({}, ada))).toBe(
		'A field rule returns a boolean.',
	)
})
