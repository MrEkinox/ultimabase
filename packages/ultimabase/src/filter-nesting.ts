// How far a filter nests: its levels (D-228), and the copies its `oneOf`s
// write of what they hold (D-494).
import { InvalidQuery } from './errors.ts'

/** The most levels a filter nests, well within the stack (D-228). */
export const maxFilterDepth = 32

/** Refuses a filter `depth` levels deep, past `maxFilterDepth` (D-228). */
export function checkDepth(depth: number, path: string): void {
	if (depth <= maxFilterDepth) return
	throw new InvalidQuery(
		path,
		`${path}: the filter is nested more than ${maxFilterDepth} levels deep.`,
	)
}

/** The most copies a filter's nested `oneOf`s write (D-494). */
const maxCopies = 250

/** Where a filter sits: its level, and the `oneOf`s it is copied by. */
export type Nesting = {
	readonly depth: number
	/** The `is` and `isNot` of a `oneOf` around it, each a copy per kind. */
	readonly oneOfs: number
	readonly copies: { count: number }
}

/** The whole filter: level 1, no copy yet. */
export const sentFilter = (): Nesting => ({
	depth: 1,
	oneOfs: 0,
	copies: { count: 0 },
})

export const under = (nesting: Nesting): Nesting => ({
	...nesting,
	depth: nesting.depth + 1,
})

/** Under a `oneOf`'s `is` or `isNot`, which each kind takes a copy of. */
export const copying = (nesting: Nesting): Nesting => ({
	...nesting,
	oneOfs: nesting.oneOfs + 1,
})

/**
 * Refuses a filter past either bound: its level (D-228), and the copies
 * made of what two `oneOf`s or more hold, the kinds of each multiplied.
 */
export function checkNesting(
	{ depth, oneOfs, copies }: Nesting,
	path: string,
): void {
	checkDepth(depth, path)
	if (oneOfs < 2) return
	copies.count += 1
	if (copies.count <= maxCopies) return
	throw new InvalidQuery(
		path,
		`${path}: the filter's nested oneOf is and isNot write more than ${maxCopies.toLocaleString('en-US')} filters, one per kind each. Name a kind instead.`,
	)
}
