// The bound on graphql-js's overlapping-fields rule (D-107): the rule
// compares every two fields that merge under one response key, so a
// document whose merged fields make more than `maxPairs` such pairs is
// refused before it is validated. Two identical leaves, as the `id` and
// `__typename` of fragments spread side by side, count for a twentieth of a
// pair (#359).
import type {
	DocumentNode,
	FieldNode,
	FragmentDefinitionNode,
	SelectionSetNode,
} from 'graphql'
import { GraphQLError, Kind, print } from 'graphql'

/** At about 28 µs a pair, the rule's slowest, about 30 ms of validation. */
const maxPairs = 1000

/**
 * A pair's cost, in twentieths: two identical leaves take about 0.05 µs,
 * so 20,000 of them stay under 2 ms of validation.
 */
const pair = 20

/** Fields of one key, and those that came from each place (see `merged`). */
interface Merged {
	readonly fields: FieldNode[]
	readonly from: Map<string, FieldNode[]>
}

const pairsOf = (fields: number) => (fields * (fields - 1)) / 2

/** The cost of comparing every two of `fields`, in twentieths of a pair. */
function costOf(fields: readonly FieldNode[]): number {
	if (fields.length < 2) return 0
	// Same name, alias, arguments and directives, and no selection.
	const leaves = new Map<string, number>()
	for (const field of fields) {
		if (field.selectionSet !== undefined) continue
		const plain = !field.arguments?.length && !field.directives?.length
		const leaf = plain ? field.name.value : print(field)
		leaves.set(leaf, (leaves.get(leaf) ?? 0) + 1)
	}
	let same = 0
	for (const count of leaves.values()) same += pairsOf(count)
	return (pairsOf(fields.length) - same) * pair + same
}

/** The refusal of a document whose fields of one key make too many pairs. */
export function overlapRefusal(
	document: DocumentNode,
): GraphQLError | undefined {
	const fragments = new Map<string, FragmentDefinitionNode>()
	for (const definition of document.definitions) {
		if (definition.kind === Kind.FRAGMENT_DEFINITION) {
			fragments.set(definition.name.value, definition)
		}
	}
	// A selection set merged with no other is counted once, wherever it is
	// reached, as the rule compares its fields once.
	const counted = new Set<SelectionSetNode>()
	let cost = 0
	// The key that cost the most, for the message.
	let worst = { key: '', times: 0, cost: 0 }
	/**
	 * The fields of `sets` by response key, fragments spread once, each with
	 * how many came from each fragment spread in `sets`, or from `sets`.
	 */
	const merged = (sets: readonly SelectionSetNode[]) => {
		const byKey = new Map<string, Merged>()
		const spread = new Set<string>()
		const collect = (set: SelectionSetNode, from: string): void => {
			for (const selection of set.selections) {
				if (selection.kind === Kind.FIELD) {
					const key = selection.alias?.value ?? selection.name.value
					const same: Merged = byKey.get(key) ?? { fields: [], from: new Map() }
					byKey.set(key, same)
					same.fields.push(selection)
					const own = same.from.get(from)
					if (own === undefined) same.from.set(from, [selection])
					else own.push(selection)
				} else if (selection.kind === Kind.INLINE_FRAGMENT) {
					collect(selection.selectionSet, from)
				} else {
					const name = selection.name.value
					const fragment = fragments.get(name)
					if (fragment === undefined || spread.has(name)) continue
					spread.add(name)
					collect(fragment.selectionSet, from === '' ? name : from)
				}
			}
		}
		for (const set of sets) collect(set, '')
		return byKey
	}
	const walk = (sets: readonly SelectionSetNode[]): void => {
		const [only] = sets
		if (sets.length === 1 && only !== undefined) {
			if (counted.has(only)) return
			counted.add(only)
		}
		for (const [key, { fields, from }] of merged(sets)) {
			if (cost > maxPairs * pair) return
			let added = costOf(fields)
			// The pairs within a fragment are counted where it is defined.
			for (const [fragment, own] of from) {
				if (fragment !== '') added -= costOf(own)
			}
			cost += added
			if (added > worst.cost) worst = { key, times: fields.length, cost: added }
			if (from.size === 1 && !from.has('')) continue
			const below = fields.flatMap((field) => field.selectionSet ?? [])
			if (below.length > 0) walk(below)
		}
	}
	for (const definition of document.definitions) {
		if (
			definition.kind === Kind.OPERATION_DEFINITION ||
			definition.kind === Kind.FRAGMENT_DEFINITION
		) {
			walk([definition.selectionSet])
		}
	}
	if (cost <= maxPairs * pair) return undefined
	const [times, pairs, most] = [worst.times, Math.ceil(cost / pair), maxPairs]
	const [t, p, m] = [times, pairs, most].map((n) => n.toLocaleString('en-US'))
	return new GraphQLError(
		`The document repeats "${worst.key}" ${t} times under one name (${p} field pairs, at most ${m}). Ask for it once, or merge the fragments that repeat it.`,
	)
}
