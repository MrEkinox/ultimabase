// A board whose mask hides the pieces on the cells it covers: each piece
// stores whether it is visible, and the board's write and the piece's write
// each read the other's row.
import { asMaster, defineModel } from 'ultimabase'

/** Whether a mask leaves a cell visible: bit `cell` of `mask` hides it. */
export const visible = (mask: number, cell: number): boolean =>
	(mask & (1 << cell)) === 0

//#region board
export const Board = defineModel({
	name: 'Board',
	fields: (f) => ({ mask: f.number({ integer: true, default: 0 }) }),
}).with({
	hooks: {
		afterUpdate: async ({ record }) => {
			const where = { boardId: record.id }
			// Locked: a piece that moves meanwhile is read once it committed.
			const pieces = await Piece.findMany({ where, lock: 'update' }, asMaster)
			for (const piece of pieces) {
				const data = { visible: visible(record.mask, piece.cell) }
				await Piece.update({ where: { id: piece.id }, data }, asMaster)
			}
		},
	},
})
//#endregion

//#region piece
export const Piece = defineModel({
	name: 'Piece',
	fields: (f) => ({
		boardId: f.string(),
		cell: f.number({ integer: true }),
		visible: f.boolean({ default: true }),
	}),
}).with({
	hooks: {
		// A new piece holds no row yet: it locks its board.
		beforeCreate: async ({ data }) => {
			const read = { where: { id: data.boardId }, lock: 'update' } as const
			const board = await Board.findUniqueOrThrow(read, asMaster)
			data.visible = visible(board.mask, data.cell)
		},
		// A moved piece holds its own row: it reads its board without a lock.
		beforeUpdate: async ({ record, data }) => {
			if (data.cell === undefined) return
			const where = { id: record.boardId }
			const board = await Board.findUniqueOrThrow({ where }, asMaster)
			data.visible = visible(board.mask, data.cell)
		},
	},
})
//#endregion
