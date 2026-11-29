// A board whose mask hides the pieces on the cells it covers: each piece
// stores whether it is visible, and the board's write and the piece's write
// each read the other's row.
import { defineModel, master } from 'ultimabase'

const as = { as: master }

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
			const pieces = await Piece.findMany({ where, lock: 'update' }, as)
			for (const piece of pieces) {
				const data = { visible: visible(record.mask, piece.cell) }
				await Piece.update({ where: { id: piece.id }, data }, as)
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
			const where = { id: data.boardId }
			const board = await Board.findUniqueOrThrow({ where, lock: 'update' }, as)
			data.visible = visible(board.mask, data.cell)
		},
		// A moved piece holds its own row: it reads its board without a lock.
		beforeUpdate: async ({ record, data }) => {
			if (data.cell === undefined) return
			const where = { id: record.boardId }
			const board = await Board.findUniqueOrThrow({ where }, as)
			data.visible = visible(board.mask, data.cell)
		},
	},
})
//#endregion
