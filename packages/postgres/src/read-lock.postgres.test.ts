// A flag derived from another row, kept right by `lock: 'update'` (D-418): a
// piece is hidden on a board cell its mask covers. A piece's write reads the
// board; a board's write sets its pieces' flags. Each holds the row it writes,
// so the board's write locks the pieces it reads, and a new piece, which holds
// no row yet, locks its board: both lock the board, then the pieces.
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import type { Logger } from 'ultimabase'
import { defineApp, defineModel, master } from 'ultimabase'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAdapter } from './adapter.ts'

const servers =
	'postgres://postgres:postgres@localhost:54315/postgres postgres://postgres:postgres@localhost:54318/postgres'
const urls = (process.env['TEST_DATABASE_URL'] ?? servers)
	.split(' ')
	.filter((url) => url !== '')

async function run(url: string, statement: string): Promise<void> {
	const client = new Client({ connectionString: url })
	await client.connect()
	try {
		await client.query(statement)
	} finally {
		await client.end()
	}
}

function inSchema(url: string, schema: string): string {
	const separator = url.includes('?') ? '&' : '?'
	const options = `-c search_path=${schema}`
	return `${url}${separator}options=${encodeURIComponent(options)}`
}

const quiet: Logger = {
	info: () => undefined,
	warn: () => undefined,
	error: () => undefined,
	child: () => quiet,
}
const M = { as: master }

/** Run once by the next piece hook, after it read the board. */
let hold: (() => Promise<void>) | undefined
const held = async () => {
	const pending = hold
	hold = undefined
	await pending?.()
}

const visible = (mask: number, cell: number) => (mask & (1 << cell)) === 0

const Board = defineModel({
	name: 'Board',
	fields: (f) => ({ mask: f.number({ integer: true }) }),
}).with({
	hooks: {
		afterUpdate: async ({ record }) => {
			const where = { board: record.id }
			// Locked: a piece another write holds is read once it commits.
			const pieces = await Piece.findMany({ where, lock: 'update' }, M)
			await held()
			for (const piece of pieces) {
				const data = { visible: visible(record.mask, piece.cell) }
				await Piece.update({ where: { id: piece.id }, data }, M)
			}
		},
	},
})

const Piece = defineModel({
	name: 'Piece',
	fields: (f) => ({
		board: f.string(),
		cell: f.number({ integer: true }),
		visible: f.boolean({ default: true }),
	}),
}).with({
	hooks: {
		// A new piece holds no row: it locks its board, then reads it.
		beforeCreate: async ({ data }) => {
			const where = { id: data.board }
			const board = await Board.findUniqueOrThrow({ where, lock: 'update' }, M)
			data.visible = visible(board.mask, data.cell)
			await held()
		},
		// A moved piece is locked already: it reads its board without a lock.
		beforeUpdate: async ({ record, data }) => {
			if (data.cell === undefined) return
			const where = { id: record.board }
			const board = await Board.findUniqueOrThrow({ where }, M)
			data.visible = visible(board.mask, data.cell)
			await held()
		},
	},
})

async function waitingOnLock(watcher: Client): Promise<void> {
	for (let tries = 0; tries < 300; tries += 1) {
		const { rows } = await watcher.query<{ n: number }>(
			`select count(*)::int as n from pg_stat_activity
			 where wait_event_type = 'Lock' and query ilike '%"piece"%'
			 or wait_event_type = 'Lock' and query ilike '%"board"%'`,
		)
		if ((rows[0]?.n ?? 0) > 0) return
		await new Promise((resolve) => setTimeout(resolve, 10))
	}
	throw new Error('The write never waited on the row lock.')
}

for (const url of urls) {
	describe(`a flag derived from another row on ${url}`, () => {
		let schema = ''
		let app: ReturnType<typeof defineApp>
		let watcher: Client
		beforeEach(async () => {
			hold = undefined
			schema = `t_${randomUUID().replaceAll('-', '')}`
			await run(url, `create schema "${schema}"`)
			const database = createAdapter({ url: inSchema(url, schema) })
			app = defineApp({ database, models: [Board, Piece], logger: quiet })
			await app.start()
			watcher = new Client({ connectionString: url })
			await watcher.connect()
		})
		afterEach(async () => {
			await watcher.end()
			await app.stop()
			await run(url, `drop schema "${schema}" cascade`)
		})

		/**
		 * Runs `first` until its hook holds, then `second` until it waits on
		 * a row lock, or ends: then lets `first` go on.
		 */
		async function raced(
			first: () => Promise<unknown>,
			second: () => Promise<unknown>,
		): Promise<void> {
			const reached = Promise.withResolvers<void>()
			const release = Promise.withResolvers<void>()
			hold = async () => {
				reached.resolve()
				await release.promise
			}
			const one = first()
			await reached.promise
			const two = second()
			await Promise.race([two, waitingOnLock(watcher)])
			release.resolve()
			await Promise.all([one, two])
		}

		it('hides a piece moved under the mask a board write sets meanwhile', async () => {
			const board = await Board.create({ data: { mask: 0 } }, M)
			const data = { board: board.id, cell: 0 }
			const piece = await Piece.create({ data }, M)
			await raced(
				async () =>
					Piece.update({ where: { id: piece.id }, data: { cell: 2 } }, M),
				async () =>
					Board.update({ where: { id: board.id }, data: { mask: 4 } }, M),
			)
			const where = { id: piece.id }
			const found = await Piece.findUniqueOrThrow({ where }, M)
			expect(found).toMatchObject({ cell: 2, visible: false })
		})

		it('hides a piece created under the mask a board write sets meanwhile', async () => {
			const board = await Board.create({ data: { mask: 0 } }, M)
			await raced(
				async () =>
					Board.update({ where: { id: board.id }, data: { mask: 4 } }, M),
				async () => Piece.create({ data: { board: board.id, cell: 2 } }, M),
			)
			const [found] = await Piece.findMany({}, M)
			expect(found).toMatchObject({ cell: 2, visible: false })
		})
	})
}
