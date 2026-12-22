// The limits of a request of a caller other than Master (D-107): how deep it
// nests, how many rows it may read (D-480) and, unless it is live (D-154),
// return.
import { badInput } from '@ultimabase/http/internal'
import type { Caller } from 'ultimabase'
import type { Api } from './entries.ts'
import type { Shape } from './shapes.ts'
import { depthOf, rowsBelow } from './shapes.ts'

/**
 * Refuses a request above the limits. `rows` is what its own list asks for,
 * and `read` what it reads for them; a live one, whose rows `maxLive` bounds,
 * gives neither.
 */
export function bounded(
	api: Api,
	caller: Caller,
	shape: Shape,
	rows?: number,
	read: number | undefined = rows,
): void {
	if (caller.kind === 'master') return
	const depth = depthOf(shape)
	if (depth > api.maxDepth) {
		throw badInput(
			`The request is nested ${depth} levels deep, its orderBy included; the most is ${api.maxDepth}.`,
		)
	}
	if (rows !== undefined && rows + rowsBelow(shape, rows) > api.maxRows) {
		const fewer = api.pagination === 'list' ? 'take' : 'first or last'
		throw badInput(
			`The request asks for more than ${api.maxRows.toLocaleString('en-US')} rows. Ask for fewer with ${fewer}.`,
		)
	}
	const most = api.maxRows * (rows === undefined ? 50 : 2)
	const each = read ?? 1
	if (each + rowsBelow(shape, each, true) <= most) return
	throw badInput(
		`The request reads more than ${most.toLocaleString('en-US')} rows, the one past each page included. Nest fewer lists.`,
	)
}
