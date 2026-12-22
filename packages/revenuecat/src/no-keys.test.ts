// An application without keys (D-457 point 2): it starts, serves its
// catalog from the code, refuses each call with PAYMENT_UNAVAILABLE and
// the webhook with 503, and its jobs never reach RevenueCat.
import { runJobs } from '@ultimabase/testing'
import { describe, expect, it, vi } from 'vitest'
import { revenueCat } from './calls.ts'
import {
	gemPack,
	M,
	pro,
	revenueCatApp,
	revenueCatTest,
	User,
} from './test/app.ts'
import { postEvent } from './testing.ts'

const { app, fake, lines } = revenueCatApp(
	{ keys: undefined, catalog: true },
	undefined,
	true,
)
const test = revenueCatTest(app, lines)
const unavailable = { code: 'PAYMENT_UNAVAILABLE' }

describe('without keys', () => {
	it('serves the catalog from the code', async () => {
		const response = await fetch(`${test.url}/api/functions/revenueCatCatalog`)
		expect(response.status).toBe(200)
		expect(await response.json()).toMatchObject({
			subscriptions: [{ key: pro.key }],
			purchases: [{ key: gemPack.key, ids: ['gems_500'] }],
		})
	})

	it('refuses each call that reaches RevenueCat', async () => {
		const payer = await User.create({ data: { email: 'ada@example.com' } }, M)
		const until = new Date(Date.now() + 60_000)
		const calls = [
			() => revenueCat.sync(payer),
			() => revenueCat.portal({ payer }),
			() => revenueCat.cancelAtPeriodEnd(payer),
			() =>
				revenueCat.grantEntitlement({ payer, entitlement: 'premium', until }),
			() => revenueCat.revokeEntitlement({ payer, entitlement: 'premium' }),
		]
		for (const call of calls) {
			await expect(call()).rejects.toMatchObject(unavailable)
		}
	})

	it('answers the webhook 503, and its jobs reach nothing', async () => {
		const response = await postEvent(test.url, '{}', {
			secret: 'whatever-secret',
		})
		expect(response.status).toBe(503)
		expect(await response.json()).toStrictEqual({
			code: 'PAYMENT_UNAVAILABLE',
			message: 'Payments are unavailable.',
		})
		vi.useFakeTimers({ toFake: ['Date'] })
		try {
			vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000)
			await runJobs()
		} finally {
			vi.useRealTimers()
		}
		expect(fake.calls).toStrictEqual([])
	})
})
