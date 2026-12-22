// The adapter contract suite (D-02, D-73, D-94): what every adapter does
// alike, checked through the kernel's public API.
import type { Adapter } from 'ultimabase'
import { describe } from 'vitest'
import { aggregateFields } from './aggregate-fields.ts'
import { aggregates } from './aggregates.ts'
import { bulkReturns } from './bulk-returns.ts'
import { buckets } from './buckets.ts'
import { calendarDays } from './days.ts'
import { cases } from './cases.ts'
import { cascades } from './cascades.ts'
import { countFields } from './count-fields.ts'
import { counts } from './counts.ts'
import { decimals } from './decimals.ts'
import { distincts } from './distincts.ts'
import { empties } from './empties.ts'
import { exists } from './exists.ts'
import { feeds } from './feeds.ts'
import { firsts } from './firsts.ts'
import { equalNullsCases } from './equal-nulls-cases.ts'
import { groups } from './groups.ts'
import { jsonPaths } from './json-paths.ts'
import { lists } from './lists.ts'
import { nested } from './nested.ts'
import { nestedLists } from './nested-lists.ts'
import { numbers } from './numbers.ts'
import { oneOfs } from './one-ofs.ts'
import { oneViews } from './one-views.ts'
import { partialUniqueCases } from './partial-unique-cases.ts'
import { projection } from './projection.ts'
import { pages } from './pages.ts'
import { reads } from './reads.ts'
import { relationFilters } from './relation-filters.ts'
import { roundTrips } from './round-trips.ts'
import { ruleRoundTrips } from './rule-round-trips.ts'
import { searches } from './searches.ts'
import { sorts } from './sorts.ts'
import { transactions } from './transactions.ts'
import { uniqueCases } from './unique-cases.ts'
import { virtuals } from './virtuals.ts'
import { writes } from './writes.ts'

export type Options = {
	/** How many round trips the adapters have made so far, BEGIN and COMMIT included (D-98). */
	readonly roundTrips: () => number
}

/**
 * Runs the contract against the adapters `create` returns, one per test, each
 * on an empty database.
 */
export function testAdapter(
	name: string,
	create: () => Adapter,
	options: Options,
): void {
	describe(`the ${name} adapter`, () => {
		reads(create)
		pages(create)
		cases(create)
		writes(create)
		uniqueCases(create)
		partialUniqueCases(create)
		equalNullsCases(create)
		cascades(create)
		lists(create)
		jsonPaths(create)
		nested(create)
		nestedLists(create, options.roundTrips)
		numbers(create)
		bulkReturns(create)
		decimals(create)
		calendarDays(create)
		counts(create)
		relationFilters(create)
		oneViews(create)
		oneOfs(create)
		exists(create)
		countFields(create)
		aggregateFields(create)
		virtuals(create)
		aggregates(create)
		groups(create)
		buckets(create)
		firsts(create)
		distincts(create)
		sorts(create)
		searches(create)
		projection(create)
		transactions(create)
		feeds(create)
		empties(create)
		roundTrips(create, options.roundTrips)
		ruleRoundTrips(create, options.roundTrips)
	})
}
