// The ledger (D-374, D-377, D-462): a payment gives its credits once, and a
// full refund or a lost dispute takes them back, down to zero; the
// application grants and spends them in its own transaction. Each move is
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
	updateManyAndReturn(
		args: object,
		options: QueryOptions,
	): Promise<readonly Row[]>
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

/** The owner's balances of `credits`, their rows locked by the update. */
async function lockedBalances(
	balance: LedgerRows,
	owner: string,
	credits: readonly string[],
): Promise<Map<string, Row>> {
	const where = { owner: { is: { id: owner } }, credit: { in: credits } }
	const data = { amount: { increment: 0 } }
	const rows = await balance.updateManyAndReturn({ where, data }, M)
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
	await transaction(async () => {
		for (const [credit, amount] of sums) {
			await add(ledger, owner.id, credit, amount)
			const move = { credit, change: amount, reason: options.reason }
			await writeMove(ledger, owner.id, move)
		}
	})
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

/** Each owner's credits a payment gave, by credit. */
type Given = Map<string, Map<string, number>>

/**
 * What the history shows a payment gave, by owner and credit, and whether
 * it was taken back.
 */
async function movesOf(
	history: LedgerRows,
	payment: string,
): Promise<{ readonly given: Given; readonly taken: boolean }> {
	// The owner's id, to take back from the one given to (D-465 point 7).
	const include = { owner: { select: { id: true } } }
	const rows = await history.findMany({ where: { payment }, include }, M)
	const given: Given = new Map()
	for (const row of rows) {
		if (row['reason'] === 'refund' || typeof row['change'] !== 'number')
			continue
		const owner = String(Reflect.get(Object(row['owner']), 'id'))
		const credits = given.get(owner) ?? new Map<string, number>()
		const credit = String(row['credit'])
		credits.set(credit, (credits.get(credit) ?? 0) + row['change'])
		given.set(owner, credits)
	}
	return { given, taken: rows.some((row) => row['reason'] === 'refund') }
}

/** A payment, as its credits read it. */
export interface Settled {
	/** Its id where the money was taken: one payment gives once (D-462 point 4). */
	readonly id: string
	/** Whether a full refund or a lost dispute took it back. */
	readonly lost: boolean
}

/**
 * Gives the credits `sums` a paid payment gives, once, and takes back what
 * it gave once it is lost, once, down to zero (D-374, D-377 point 4). Runs in
 * the caller's transaction; without a ledger, does nothing.
 */
export async function settleCredits(
	logger: Logger,
	owner: string,
	payment: Settled,
	sums: ReadonlyMap<string, number>,
	reason: 'purchase' | 'subscription',
): Promise<void> {
	const ledger = held
	if (ledger === undefined) return
	const moves = await movesOf(ledger.history.queries, payment.id)
	let given = moves.given
	if (given.size === 0 && !moves.taken && sums.size > 0) {
		for (const [credit, amount] of sums) {
			await add(ledger, owner, credit, amount)
			const move = { credit, change: amount, reason }
			await writeMove(ledger, owner, move, payment.id)
		}
		given = new Map([[owner, new Map(sums)]])
	}
	if (!payment.lost || moves.taken) return
	// Each owner it gave to loses it, whoever holds the payment now.
	for (const [from, credits] of given) {
		await takeBack(logger, ledger, from, credits, payment.id)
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
