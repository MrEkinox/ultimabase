// The guard of the rows the payment plugins write (D-373 point 3, D-425): a
// billing or ledger row goes with the row that owns it, and alone only by
// Master.
import type { Caller, Logger } from 'ultimabase'
import { isMaster, master, PublicError } from 'ultimabase'

/** A guarded model, with the model its rows belong to. */
export interface Owned {
	readonly name: string
	readonly payer: {
		readonly name: string
		readonly queries: {
			findUnique(args: object, options: object): Promise<object | null>
		}
	}
}

/** What an `afterDelete` hook knows of the row. */
export interface Deleted {
	readonly caller: Caller
	readonly name: string
	readonly record: object
}

/**
 * The guarded model of a deleted row and its owner's id; `undefined` for
 * another model's row. A history row a caller deletes would let its payment
 * give again, so only Master deletes one alone. The hook runs in the delete's
 * transaction after its one write: an owner still stored means the row went
 * alone, and the refusal, logged, rolls the delete back.
 */
export async function goneWith<M extends Owned>(
	{ caller, name, record }: Deleted,
	models: readonly (M | undefined)[],
	logger: Pick<Logger, 'warn'>,
): Promise<{ readonly model: M; readonly payer: string } | undefined> {
	const model = models.find((one) => one?.name === name)
	// The row holds its payer, or its owner, as `{ id }`.
	const ref: unknown =
		Reflect.get(record, 'payer') ?? Reflect.get(record, 'owner')
	const payer: unknown = Reflect.get(Object(ref), 'id')
	if (model === undefined || typeof payer !== 'string') return undefined
	if (isMaster(caller)) return { model, payer }
	const where = { id: payer }
	const kept = await model.payer.queries.findUnique({ where }, { as: master })
	if (kept === null) return { model, payer }
	const details = { model: name, operation: 'delete' }
	const callerId = caller.kind === 'user' ? caller.user.id : null
	const message = `${name} delete refused.`
	logger.warn({ ...details, callerId }, message)
	throw new PublicError('ACCESS_DENIED', message, { details })
}
