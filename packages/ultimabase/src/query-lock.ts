// A read that locks the rows it finds until its transaction ends (D-418).
import { InvalidQuery } from './errors.ts'
import { isObject } from './query-values.ts'
import { writesSoFar } from './transaction.ts'

/** A read's `args` without `lock`, and whether it locks (D-418). */
export function lockOf(args: unknown): {
	readonly args: unknown
	readonly lock: boolean
} {
	if (!isObject(args) || !Object.hasOwn(args, 'lock')) {
		return { args, lock: false }
	}
	const { lock, ...rest } = args
	if (lock === undefined) return { args: rest, lock: false }
	if (lock !== 'update') {
		throw new InvalidQuery('lock', "lock must be 'update'.")
	}
	// Alone, the read's own statement would release the lock it took.
	if (writesSoFar() === undefined) {
		throw new Error(
			"A read with lock: 'update' locks its rows until its transaction ends; run it inside transaction(), or in a hook.",
		)
	}
	return { args: rest, lock: true }
}
