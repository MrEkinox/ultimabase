// The ledger (D-374, D-377, D-462): a payment gives its credits once, and a
// full refund or a lost dispute takes them back, down to zero, and a store
// that reverses the refund gives back what it took (D-466); the application
// grants and spends them in its own transaction. Each move is
// written to the application's credit history. One ledger serves every
// plugin the application runs.
import type { Logger, QueryOptions } from 'ultimabase'
import { master, PublicError, transaction } from 'ultimabase'
import type { CreditAmount } from './credit.ts'

const M: { readonly as: typeof master } = { as: master }

/** A row as the ledger reads it, from a model it does not type. */
export type Row = { readonly id: string; readonly [field: string]: unknown }

/** The queries the ledger sends to the application's models. */
export interface LedgerRows {
	findMany(args: object, options: QueryOptions): Promise<readonly Row[]>
	create(args: object, options: QueryOptions): Promise<Row>
	update(args: object, options: QueryOptions): Promise<Row>
	upsert(args: object, options: QueryOptions): Promise<Row>
}

/** The application's balance and history models. */
export interface Ledger {
	readonly balance: { readonly queries: LedgerRows }
	readonly history: { readonly queries: LedgerRows }
}

let held: Ledger | undefined
let holders = 0

/**
 * Holds the application's ledger while a plugin runs; the plugins of one
 * application hold the same one. Returns its release.
 */
export function holdLedger(ledger: Ledger): () => void {
	held = ledger
	holders += 1
	let released = false
	return () => {
		if (released) return
		released = true
		holders -= 1
		if (holders === 0) held = undefined
	}
}

/** The ledger, or `undefined` when no plugin holds one. */
export const heldLedger = (): Ledger | undefined => held

type Owner = { readonly id: string }

/** Each credit's total, `times` over, in the order first named. */
export function totals(
	credits: readonly CreditAmount[],
	times = 1,
	sums: Map<string, number> = new Map(),
): Map<string, number> {
	for (const { credit, amount } of credits) {
		sums.set(credit, (sums.get(credit) ?? 0) + amount * times)
	}
	return sums
}

/**
 * The amounts a grant or a spend moves; a bug when one is not a positive
 * integer, which `defineCredit` makes: a negative spend would add.
 */
function listOf(
	name: string,
	credits: CreditAmount | readonly CreditAmount[],
): readonly CreditAmount[] {
	const list = 'credit' in credits ? [credits] : credits
	for (const { credit, amount } of list) {
		if (!Number.isSafeInteger(amount) || amount <= 0) {
			throw new TypeError(
				`${name}: ${String(amount)} ${credit} is no positive integer.`,
			)
		}
	}
	return list
}

/**
 * The owner's balances of `credits`, locked in `id` order (D-418): an update
 * locks rows as it meets them, so two calls could each hold what one waits for.
 */
async function lockedBalances(
	balance: LedgerRows,
	owner: string,
	credits: readonly string[],
): Promise<Map<string, Row>> {
	const where = { owner: { is: { id: owner } }, credit: { in: credits } }
	const rows = await balance.findMany({ where, lock: 'update' }, M)
	return new Map(rows.map((row) => [String(row['credit']), row]))
}

const amountOf = (row: Row | undefined): number =>
	typeof row?.['amount'] === 'number' ? row['amount'] : 0

/** The ledger a call needs, or a bug: an application without its models. */
function ledgerOf(entry: string): Ledger {
	if (held === undefined) {
		throw new Error(`${entry} needs a model defineBalance returned.`)
	}
	return held
}

/** Adds to the owner's balance of `credit`, creating it at the first move. */
async function add(
	ledger: Ledger,
	owner: string,
	credit: string,
	amount: number,
): Promise<void> {
	await ledger.balance.queries.upsert(
		{
			where: { owner, credit },
			create: { owner: { connect: { id: owner } }, credit, amount },
			update: { amount: { increment: amount } },
		},
		M,
	)
}

async function writeMove(
	ledger: Ledger,
	owner: string,
	move: { credit: string; change: number; reason: string },
	payment: string | null = null,
): Promise<void> {
	const data = { owner: { connect: { id: owner } }, ...move, payment }
	await ledger.history.queries.create({ data }, M)
}

/** Adds each of `sums` to the owner's balances, and writes its move. */
async function give(
	ledger: Ledger,
	owner: string,
	sums: ReadonlyMap<string, number>,
	reason: string,
	payment: string | null = null,
): Promise<void> {
	const credits = [...sums.keys()].toSorted()
	// Locked at once as a spend does, then created in one order: calls that
	// name the same credits in another order would each hold what one waits for.
	if (credits.length > 1) {
		await lockedBalances(ledger.balance.queries, owner, credits)
	}
	for (const credit of credits) {
		const change = sums.get(credit) ?? 0
		await add(ledger, owner, credit, change)
		await writeMove(ledger, owner, { credit, change, reason }, payment)
	}
}

/**
 * Adds to each of the owner's balances without a payment, in the caller's
 * transaction when it has one (D-377 point 1). `name` names the call in a
 * message.
 */
export async function grantAs(
	name: string,
	owner: Owner,
	credits: CreditAmount | readonly CreditAmount[],
	options: { readonly reason: string },
): Promise<void> {
	const ledger = ledgerOf(name)
	const sums = totals(listOf(name, credits))
	await transaction(async () => give(ledger, owner.id, sums, options.reason))
}

/**
 * Lowers each of the owner's balances, in the caller's transaction when it
 * has one; `NOT_ENOUGH_CREDITS` when one would fall below zero, with
 * nothing changed (D-374 point 2).
 */
export async function spendAs(
	name: string,
	owner: Owner,
	credits: CreditAmount | readonly CreditAmount[],
	options: { readonly reason: string },
): Promise<void> {
	const ledger = ledgerOf(name)
	const sums = totals(listOf(name, credits))
	await transaction(async () => {
		const rows = ledger.balance.queries
		const locked = await lockedBalances(rows, owner.id, [...sums.keys()])
		const spent = [...sums].map(([credit, needed]) => {
			const row = locked.get(credit)
			const left = amountOf(row)
			if (row === undefined || left < needed) {
				throw new PublicError('NOT_ENOUGH_CREDITS', `Not enough ${credit}.`, {
					details: { credit, balance: left, needed },
				})
			}
			return { id: row.id, credit, needed }
		})
		for (const { id, credit, needed } of spent) {
			const data = { amount: { decrement: needed } }
			await rows.update({ where: { id }, data }, M)
			const move = { credit, change: -needed, reason: options.reason }
			await writeMove(ledger, owner.id, move)
		}
	})
}

/** Each owner's credits a payment moved, by credit. */
type Given = Map<string, Map<string, number>>

/** Adds `change` to `owner`'s `credit` in `moved`. */
function addTo(moved: Given, owner: string, credit: string, change: number) {
	const credits = moved.get(owner) ?? new Map<string, number>()
	credits.set(credit, (credits.get(credit) ?? 0) + change)
	moved.set(owner, credits)
}

/**
 * What the history shows a payment gave, and what its refunds took and
 * their reversals did not give back, by owner and credit (D-466).
 */
interface Moves {
	readonly given: Given
	readonly taken: Given
	/** Its refunds less its reversals: each writes one move per credit. */
	refunds: number
}

const noMoves = (): Moves => ({
	given: new Map(),
	taken: new Map(),
	refunds: 0,
})

/** Each payment's moves, read at once; none without a ledger. */
export async function movesOf(
	payments: readonly string[],
): Promise<Map<string, Moves>> {
	const read = new Map(payments.map((id) => [id, noMoves()]))
	if (held === undefined || payments.length === 0) return read
	// The owner's id, to take back from the one given to (D-465 point 7).
	const include = { owner: { select: { id: true } } }
	const where = { payment: { in: payments } }
	const rows = await held.history.queries.findMany({ where, include }, M)
	for (const row of rows) {
		const { reason, change } = row
		const moves = read.get(String(row['payment']))
		if (moves === undefined || typeof change !== 'number') continue
		const owner = String(Reflect.get(Object(row['owner']), 'id'))
		const credit = String(row['credit'])
		if (reason === 'refund' || reason === 'restored') {
			moves.refunds += reason === 'refund' ? 1 : -1
			addTo(moves.taken, owner, credit, -change)
		} else addTo(moves.given, owner, credit, change)
	}
	return read
}

/** One payment's moves, from `read` once: what it writes changes them. */
async function takeMoves(
	id: string,
	read: Map<string, Moves> | undefined,
): Promise<Moves> {
	const moves = read?.get(id)
	if (moves === undefined) return (await movesOf([id])).get(id) ?? noMoves()
	read?.delete(id)
	return moves
}

/** A payment, as its credits read it. */
export interface Settled {
	/** Its id where the money was taken: one payment gives once (D-462 point 4). */
	readonly id: string
	/** Whether a full refund or a lost dispute took it back. */
	readonly lost: boolean
	/**
	 * Whether, not lost, it says a store reversed its refund: a payment
	 * plugin that reads only a refund's absence leaves it out (D-466).
	 */
	readonly restores?: boolean
}

/**
 * Gives the credits `sums` a paid payment gives, once; takes back what it
 * gave once it is lost, down to zero; and gives back what that took once a
 * store reverses the refund (D-374, D-377 point 4, D-466). Runs in the
 * caller's transaction; without a ledger, does nothing. `read` is what
 * `movesOf` read of several payments, in this transaction.
 */
export async function settleCredits(
	logger: Logger,
	owner: string,
	payment: Settled,
	sums: ReadonlyMap<string, number>,
	reason: 'purchase' | 'subscription',
	read?: Map<string, Moves>,
): Promise<void> {
	const ledger = held
	if (ledger === undefined) return
	const moves = await takeMoves(payment.id, read)
	const out = moves.refunds > 0
	let given = moves.given
	if (given.size === 0 && moves.taken.size === 0 && sums.size > 0) {
		await give(ledger, owner, sums, reason, payment.id)
		given = new Map([[owner, new Map(sums)]])
	}
	const restores = !payment.lost && payment.restores === true
	if (!(out ? restores : payment.lost)) return
	const moved = out ? moves.taken : given
	// Another plugin may settle the payment at once, under a lock of its own
	// (D-462 point 4): the balances' locks, then the history read again, leave
	// one refund or one reversal.
	for (const [holder, credits] of moved) {
		await lockedBalances(ledger.balance.queries, holder, [...credits.keys()])
	}
	const latest = await takeMoves(payment.id, undefined)
	if (latest.refunds > 0 !== out) return
	if (payment.lost) {
		// Each owner it gave to loses it, whoever holds the payment now.
		for (const [from, credits] of moved) {
			await takeBack(logger, ledger, from, credits, payment.id)
		}
	} else {
		for (const [to, credits] of moved) {
			for (const [credit, amount] of credits) {
				if (amount > 0) await add(ledger, to, credit, amount)
				const move = { credit, change: amount, reason: 'restored' }
				await writeMove(ledger, to, move, payment.id)
			}
		}
	}
}

/** Takes back from `owner` what a lost payment gave, down to zero. */
async function takeBack(
	logger: Logger,
	ledger: Ledger,
	owner: string,
	credits: ReadonlyMap<string, number>,
	payment: string,
): Promise<void> {
	const rows = ledger.balance.queries
	const locked = await lockedBalances(rows, owner, [...credits.keys()])
	for (const [credit, amount] of credits) {
		const row = locked.get(credit)
		const taken = Math.min(amount, amountOf(row))
		if (taken < amount) {
			const details = { owner, credit, payment }
			logger.warn(
				{ ...details, spent: amount - taken },
				`${credit} of a refunded payment were already spent: they stay spent.`,
			)
		}
		if (row !== undefined && taken > 0) {
			const data = { amount: { decrement: taken } }
			await rows.update({ where: { id: row.id }, data }, M)
		}
		const move = { credit, change: -taken, reason: 'refund' }
		await writeMove(ledger, owner, move, payment)
	}
}
