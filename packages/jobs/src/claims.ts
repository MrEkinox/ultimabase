// Claims due rows (D-221, D-427): a row is due once its time has come and no
// instance holds it; a pass claims its unkeyed rows with one update.
import type { RecordOf, WhereOf } from 'ultimabase'
import { lease } from './lease.ts'
import { JobsRun, M } from './model.ts'
import type { Due, Running } from './state.ts'

type Row = RecordOf<typeof JobsRun>

/** The rows due at `now` that no instance holds, of the jobs it declares. */
export function due(app: Running, now: Date): WhereOf<typeof JobsRun> {
	return {
		job: { in: [...app.jobs.keys()] },
		state: 'pending',
		dueAt: { lte: now },
		OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
	}
}

/** A row a pass claimed for its run, with the time it did. */
export interface Claimed {
	readonly row: Row | undefined
	readonly now: number
	readonly held: Date
}

/**
 * Claims the unkeyed rows of `targets` for a lease, with one update that
 * returns them (D-427): each one's row, or none when another instance holds
 * it, by id.
 */
export async function claimAll(
	app: Running,
	targets: readonly Due[],
	now: number,
): Promise<Map<string, Claimed>> {
	const id = { in: targets.filter((t) => t.key === null).map((t) => t.id) }
	const claimed = new Map<string, Claimed>()
	if (id.in.length === 0) return claimed
	const held = new Date(now + lease)
	const where = { AND: [{ id }, due(app, new Date(now))] }
	const data = { lockedUntil: held, attempts: { increment: 1 } }
	const rows = await JobsRun.updateManyAndReturn({ where, data }, M)
	const byId = new Map(rows.map((row) => [row.id, row]))
	for (const i of id.in) claimed.set(i, { row: byId.get(i), now, held })
	return claimed
}
