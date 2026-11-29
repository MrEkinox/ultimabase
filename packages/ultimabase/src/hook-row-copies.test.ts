// The row a write returns, which its `after*` hooks get first (D-423,
// D-426): a hook gets its own copy, and the row while only that write
// changed it (D-429).
import { setTimeout } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { defineApp, defineModel, master, memory, transaction } from './index.ts'

const M = { as: master }
/** What the commit hook of `Day` and the update hook of `Note` got. */
const seen: unknown[] = []
/** Whether the hook of `Day` changes its record in place. */
let mutates = false

const Day = defineModel({
	name: 'Day',
	fields: (f) => ({ at: f.dateTime() }),
}).with({
	hooks: {
		afterCreate: ({ record }) => {
			if (mutates) record.at.setTime(0)
		},
		afterCreateCommit: ({ record }) => {
			seen.push(record.at.getTime())
		},
	},
})

const Note = defineModel({
	name: 'Note',
	fields: (f) => ({
		a: f.number({ default: 0 }),
		b: f.number({ default: 0 }),
	}),
}).with({
	hooks: {
		afterUpdate: ({ record, previous }) => {
			if (previous.a === 0) seen.push({ a: record.a, b: record.b })
		},
	},
})

let app: ReturnType<typeof defineApp>
/** Whether the next update's answer comes back late, as over a network. */
let slow = false

beforeEach(async () => {
	seen.length = 0
	mutates = false
	slow = false
	const database = memory()
	const begin = database.begin.bind(database)
	database.begin = async (options) => {
		const tx = await begin(options)
		const write = tx.write.bind(tx)
		tx.write = async (sent) => {
			const rows = await write(sent)
			if (slow && sent.changes.some((c) => c.kind === 'update')) {
				slow = false
				await setTimeout(20)
			}
			return rows
		}
		return tx
	}
	app = defineApp({ database, models: [Day, Note] })
	await app.start()
})
afterEach(async () => {
	await app.stop()
})

it('gives the caller the row as stored, whatever its hook does with its record', async () => {
	mutates = true
	const day = await Day.create({ data: { at: new Date(5000) } }, M)
	expect(day.at.getTime()).toBe(5000)
	const stored = await Day.findUniqueOrThrow({ where: { id: day.id } }, M)
	expect(stored.at.getTime()).toBe(5000)
})

it('gives a commit hook the row as stored, whatever the caller does with its row', async () => {
	await transaction(async () => {
		const day = await Day.create({ data: { at: new Date(5000) } }, M)
		day.at.setTime(0)
	})
	expect(seen).toEqual([5000])
})

it('reads the row for a hook when another write ran while the write was sent', async () => {
	const note = await Note.create({ data: {} }, M)
	await transaction(async () => {
		slow = true
		await Promise.all([
			Note.update({ where: { id: note.id }, data: { a: 1 } }, M),
			(async () => {
				await setTimeout(5)
				await Note.updateMany({ where: { id: note.id }, data: { b: 2 } }, M)
			})(),
		])
	})
	// The update's hook runs once both wrote: the row holds b = 2.
	expect(seen[0]).toEqual({ a: 1, b: 2 })
})
