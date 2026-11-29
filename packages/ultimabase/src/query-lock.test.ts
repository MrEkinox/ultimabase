// `lock: 'update'` on a read (D-418): taken inside a transaction, refused
// outside one. The lock itself shows on PostgreSQL, in
// read-lock.postgres.test.ts; memory() runs its transactions one at a time.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defineApp, defineModel, master, memory, transaction } from './index.ts'

const M = { as: master }
const seen: unknown[] = []

const Board = defineModel({
	name: 'Board',
	fields: (f) => ({ mask: f.number({ integer: true }) }),
})

const Piece = defineModel({
	name: 'Piece',
	fields: (f) => ({ board: f.one(() => Board) }),
}).with({
	hooks: {
		beforeCreate: async () => {
			seen.push(await Board.findFirstOrThrow({ lock: 'update' }, M))
		},
	},
})

/** A locked read of `args`, which no type allows, inside a transaction. */
const refused = async (args: unknown) =>
	transaction(async () => {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the value no type allows, as JavaScript sends it.
		await Board.findMany(args as { lock: 'update' }, M)
	})

describe("a read with lock: 'update' (D-418)", () => {
	let app: ReturnType<typeof defineApp>
	beforeEach(async () => {
		seen.length = 0
		app = defineApp({ database: memory(), models: [Board, Piece] })
		await app.start()
	})
	afterEach(async () => app.stop())

	it("reads in a mutation's hook, and in transaction()", async () => {
		const board = await Board.create({ data: { mask: 3 } }, M)
		const connect = { id: board.id }
		await Piece.create({ data: { board: { connect } } }, M)
		expect(seen).toMatchObject([{ id: board.id, mask: 3 }])
		const read = async () => ({
			many: await Board.findMany({ lock: 'update' }, M),
			first: await Board.findFirst({ lock: 'update' }, M),
			unique: await Board.findUniqueOrThrow(
				{ where: connect, lock: 'update' },
				M,
			),
		})
		expect(await transaction(read)).toMatchObject({
			many: [{ mask: 3 }],
			first: { mask: 3 },
			unique: { mask: 3 },
		})
	})

	it('is refused outside a transaction, where nothing would hold it', async () => {
		const board = await Board.create({ data: { mask: 3 } }, M)
		const where = { id: board.id }
		await expect(Board.findMany({ lock: 'update' }, M)).rejects.toThrow(
			"A read with lock: 'update' locks its rows until its transaction ends",
		)
		await expect(
			Board.findUnique({ where, lock: 'update' }, M),
		).rejects.toThrow('inside transaction()')
		// Left undefined, it asks for no lock.
		const unlocked = await Board.findUnique({ where, lock: undefined }, M)
		expect(unlocked).toMatchObject({ mask: 3 })
	})

	it('takes only update, and no distinct', async () => {
		for (const lock of ['delete', null]) {
			await expect(refused({ lock })).rejects.toMatchObject({
				code: 'INVALID_QUERY',
				message: "lock must be 'update'.",
			})
		}
		await expect(
			refused({ lock: 'update', distinct: ['mask'] }),
		).rejects.toMatchObject({
			code: 'INVALID_QUERY',
			message: 'lock and distinct cannot be used together.',
		})
	})
})
