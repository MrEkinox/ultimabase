// The balance audit (D-379 point 2, D-462 point 1): each balance is the sum
// of its history, read in pages of owners. It logs a difference and never
// writes; each payment plugin's daily job runs it.
import type { Logger, QueryOptions } from 'ultimabase'
import { master, transaction } from 'ultimabase'
import type { Row } from './ledger.ts'

const M: { readonly as: typeof master } = { as: master }
/** The owners read at once. */
const page = 500

type Read = (args: object, options: QueryOptions) => Promise<readonly Row[]>

/** The models the audit reads: the balance, its history and their owner. */
export interface Audited {
	readonly balance: { readonly queries: { readonly findMany: Read } }
	readonly history: {
		readonly queries: {
			groupBy(args: object, options: QueryOptions): Promise<readonly object[]>
		}
	}
	readonly owner: { readonly queries: { readonly findMany: Read } }
}

const idOf = (value: unknown): string | undefined => {
	const id: unknown =
		typeof value === 'object' && value !== null
			? Reflect.get(value, 'id')
			: undefined
	return typeof id === 'string' ? id : undefined
}

const numberOf = (value: unknown): number =>
	typeof value === 'number' ? value : 0

type Sum = { owner: string; credit: string; sum: number }

/** Each owner's sums, by `owner credit`, from rows or groups. */
function sums(rows: readonly object[], read: (row: object) => number) {
	const found = new Map<string, Sum>()
	for (const row of rows) {
		const owner = idOf(Reflect.get(row, 'owner'))
		const credit: unknown = Reflect.get(row, 'credit')
		if (owner === undefined || typeof credit !== 'string') continue
		found.set(`${owner} ${credit}`, { owner, credit, sum: read(row) })
	}
	return found
}

/** Logs each balance of these owners that is not the sum of its history. */
async function auditOwners(
	{ balance, history }: Audited,
	ids: readonly string[],
	logger: Logger,
): Promise<void> {
	const where = { owner: { is: { id: { in: ids } } } }
	const [balances, moves] = await transaction(
		async () =>
			[
				await balance.queries.findMany(
					{
						where,
						select: {
							owner: { select: { id: true } },
							credit: true,
							amount: true,
						},
					},
					M,
				),
				await history.queries.groupBy(
					{ by: ['owner', 'credit'], where, _sum: { change: true } },
					M,
				),
			] as const,
		{ isolation: 'serializable' },
	)
	const held = sums(balances, (row) => numberOf(Reflect.get(row, 'amount')))
	const summed = sums(moves, (row) =>
		numberOf(Reflect.get(Object(Reflect.get(row, '_sum')), 'change')),
	)
	for (const key of new Set([...held.keys(), ...summed.keys()])) {
		const one = held.get(key) ?? summed.get(key)
		const amount = held.get(key)?.sum ?? 0
		const sum = summed.get(key)?.sum ?? 0
		if (one === undefined || amount === sum) continue
		const { owner, credit } = one
		logger.error(
			{ owner, credit, balance: amount, history: sum },
			'A balance is not the sum of its history.',
		)
	}
}

/** Logs each balance that is not the sum of its history (D-379 point 2). */
export async function auditBalances(
	models: Audited,
	logger: Logger,
): Promise<void> {
	let cursor: string | undefined
	for (;;) {
		const owners = await models.owner.queries.findMany(
			{
				select: { id: true },
				orderBy: { id: 'asc' },
				take: page,
				...(cursor === undefined ? {} : { cursor: { id: cursor }, skip: 1 }),
			},
			M,
		)
		const ids = owners.map(({ id }) => id)
		if (ids.length > 0) await auditOwners(models, ids, logger)
		cursor = ids.at(-1)
		if (ids.length < page) return
	}
}
