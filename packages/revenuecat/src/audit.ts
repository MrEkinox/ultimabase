// The daily job (D-460 point 6): the ledger's balances, then the products
// RevenueCat sells that the catalog does not name. It never writes.
import type { RecurringJob } from '@ultimabase/jobs'
import { defineJob } from '@ultimabase/jobs'
import { auditBalances } from '@ultimabase/credits/internal'
import type { Logger } from 'ultimabase'
import { differences } from './catalog.ts'
import { runningOf } from './running.ts'

const day = 24 * 60 * 60 * 1000

async function audit(logger: Logger): Promise<void> {
	const running = runningOf('revenuecat.daily')
	const { balance, history } = running
	if (balance !== undefined && history !== undefined) {
		await auditBalances({ balance, history, owner: balance.payer }, logger)
	}
	// Last, so that an unreachable RevenueCat leaves the ledger audited.
	if (running.revenueCat === undefined) return
	const found = await differences(running.revenueCat.client, running.placed)
	for (const product of found.unknown) {
		logger.error(
			{ product },
			'A RevenueCat product is active and not in the catalog.',
		)
	}
}

export const dailyJob: RecurringJob<'revenuecat.daily'> = defineJob({
	name: 'revenuecat.daily',
	every: day,
	run: ({ logger }) => audit(logger),
})
