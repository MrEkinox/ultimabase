// What is sent apart from an open transaction of `memory()` (D-484): it does
// not wait for it, stays when it rolls back, and is not lost when it commits.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Adapter, Change, Transaction } from './adapter.ts'
import { UniqueViolation } from './adapter.ts'
import type { Logger } from './app-options.ts'
import { aside } from './aside.ts'
import { defineApp, defineModel, master } from './index.ts'
import { memory } from './memory.ts'
import { resolve } from './schema.ts'
import { apart, transaction } from './transaction.ts'

const logger: Logger = {
	info: () => undefined,
	warn: () => undefined,
	error: () => undefined,
	child: () => logger,
}

const Note = defineModel({
	name: 'Note',
	fields: (f) => ({ title: f.string({ unique: true }) }),
})

const add = (id: string, title = id): Change => ({
	kind: 'insert',
	model: 'Note',
	row: { id, title },
})
const rename = (id: string, title: string): Change => ({
	kind: 'update',
	model: 'Note',
	where: { id: { equals: id } },
	set: { title },
})

describe('memory()', () => {
	let adapter: Adapter
	let tx: Transaction
	const titles = async (from: Pick<Transaction, 'find'> = adapter) => {
		const rows = await from.find({ model: 'Note' })
		return rows.map((row) => row['title'])
	}
	/** Sent as `apart` sends it. */
	const write = async (...changes: Change[]) =>
		aside.run(true, async () => adapter.write({ changes }))

	beforeEach(async () => {
		adapter = memory()
		await adapter.start(resolve([Note]).schema, logger)
		tx = await adapter.begin()
	})

	it('keeps a write sent apart when the transaction rolls back', async () => {
		await tx.write({ changes: [add('a')] })
		await write(add('b'))
		expect(await titles()).toEqual(['b'])
		expect(await titles(tx)).toEqual(['a', 'b'])
		await tx.rollback()
		expect(await titles()).toEqual(['b'])
	})

	it('keeps it when the transaction changes its row, then commits', async () => {
		await tx.write({ changes: [add('a')] })
		await write(add('b'))
		await tx.write({ changes: [rename('b', 'c')] })
		expect(await titles()).toEqual(['b'])
		await tx.commit()
		expect(await titles()).toEqual(['a', 'c'])
	})

	it('keeps it through a savepoint that rolls back', async () => {
		await tx.write({ changes: [add('a')] })
		const lost = tx.savepoint?.(async () => {
			// Before the savepoint has tables of its own, and after.
			await write(add('b'))
			await tx.write({ changes: [add('lost')] })
			await write(add('c'))
			throw new Error('Again.')
		})
		await expect(lost).rejects.toThrow('Again.')
		expect(await titles(tx)).toEqual(['a', 'b', 'c'])
		await tx.commit()
		expect(await titles()).toEqual(['a', 'b', 'c'])
	})

	it('leaves the transaction as it was when it refuses the write', async () => {
		await write(add('taken'))
		await tx.write({ changes: [rename('taken', 'free')] })
		// Free in the transaction, taken in the store.
		await expect(write(add('b', 'taken'))).rejects.toThrow(UniqueViolation)
		expect(await titles(tx)).toEqual(['free'])
		await tx.commit()
		expect(await titles()).toEqual(['free'])
	})

	it('commits a transaction begun apart before the open one ends', async () => {
		await tx.write({ changes: [add('a')] })
		const other = await aside.run(true, async () => adapter.begin())
		await other.write({ changes: [add('b')] })
		await expect(
			other.savepoint?.(async () => {
				await other.write({ changes: [add('lost')] })
				throw new Error('Again.')
			}),
		).rejects.toThrow('Again.')
		expect(await titles()).toEqual([])
		await other.commit()
		expect(await titles()).toEqual(['b'])
		await tx.commit()
		expect(await titles()).toEqual(['a', 'b'])
	})

	it('has every other write wait for the open transaction still', async () => {
		await tx.write({ changes: [add('a')] })
		const other = await aside.run(true, async () => adapter.begin())
		await other.rollback()
		const waiting = adapter.write({ changes: [add('b')] })
		await write(add('c'))
		await new Promise((done) => setImmediate(done))
		expect(await titles()).toEqual(['c'])
		await tx.commit()
		await waiting
		expect(await titles()).toEqual(['a', 'b', 'c'])
	})

	it('has a transaction begun apart with none open hold the others', async () => {
		await tx.rollback()
		const other = await aside.run(true, async () => adapter.begin())
		await other.write({ changes: [add('a')] })
		const waiting = adapter.write({ changes: [add('b')] })
		await new Promise((done) => setImmediate(done))
		expect(await titles()).toEqual([])
		await other.commit()
		await waiting
		expect(await titles()).toEqual(['a', 'b'])
	})

	it('announces it at once, not with the transaction', async () => {
		await tx.rollback()
		const heard: unknown[] = []
		adapter = memory()
		await adapter.start(resolve([Note]).schema, logger, {
			changed: (changes) => {
				for (const change of changes) {
					if ('ids' in change) heard.push(...(change.ids ?? []))
				}
			},
			lost: () => undefined,
			missed: () => undefined,
		})
		tx = await adapter.begin()
		await tx.write({ changes: [add('a')] })
		await write(add('b'))
		await new Promise((done) => setImmediate(done))
		expect(heard).toEqual(['b'])
		await tx.commit()
		await new Promise((done) => setImmediate(done))
		expect(heard).toEqual(['b', 'a'])
	})
})

describe('apart', () => {
	let stop: (() => Promise<void>) | undefined
	afterEach(async () => stop?.())

	it('writes while the transaction it leaves is open', async () => {
		const app = defineApp({ database: memory(), models: [Note], logger })
		await app.start()
		stop = async () => app.stop()
		const M = { as: master }
		await expect(
			transaction(async () => {
				await Note.create({ data: { title: 'inside' } }, M)
				await apart(async () => Note.create({ data: { title: 'apart' } }, M))
				throw new Error('A later step failed.')
			}),
		).rejects.toThrow('A later step failed.')
		const rows = await Note.findMany({}, M)
		expect(rows.map(({ title }) => title)).toEqual(['apart'])
	})

	it('waits for the transaction of another caller', async () => {
		const app = defineApp({ database: memory(), models: [Note], logger })
		await app.start()
		stop = async () => app.stop()
		const M = { as: master }
		const { promise: ended, resolve: end } = Promise.withResolvers<void>()
		const { promise: begun, resolve: begin } = Promise.withResolvers<void>()
		const open = transaction(async () => {
			await Note.create({ data: { title: 'first' } }, M)
			begin()
			await ended
		})
		await begun
		const other = apart(async () => Note.create({ data: { title: 'last' } }, M))
		await new Promise((done) => setImmediate(done))
		const before = await Note.count({}, M)
		end()
		await Promise.all([open, other])
		expect(before).toBe(0)
		expect(await Note.count({}, M)).toBe(2)
	})
})
