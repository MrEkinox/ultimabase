// Against a RevenueCat sandbox project, as a nightly CI job runs it: the
// project sells only what the code declares, and what RevenueCat holds of a
// payer reaches the application. It needs the project's secret key in
// REVENUECAT_SECRET_KEY.
import { revenueCatSandbox } from '@ultimabase/revenuecat/sandbox'
import { testApplication } from '@ultimabase/testing'
import { asMaster } from 'ultimabase'
import { afterAll, expect, it, vi } from 'vitest'
import { Subscription, User } from './models.ts'
import { products, projectId } from './revenuecat.ts'
import { giftPremium, takeBackPremium } from './shop.ts'

//#region sandbox
// The test's own webhook secret: `deliver` signs the events with it.
const webhook = 'the-sandbox-tests-webhook-secret'
const sandbox = revenueCatSandbox({
	projectId,
	secret: process.env['REVENUECAT_SECRET_KEY'],
	webhook,
	// A Web Purchase Link's sandbox address, from the dashboard.
	purchaseLink: 'https://pay.rev.cat/sandbox/abcdefghijklmnop/',
})
//#endregion

//#region app
vi.stubEnv('REVENUECAT_WEBHOOK_SECRET', webhook)
const { app } = await import('./app.ts')
const test = testApplication(app)
// Deletes the customers of the run's payers from the project.
afterAll(async () => {
	await sandbox.cleanup()
})
//#endregion

//#region catalog
it('finds in RevenueCat only what the code sells', async () => {
	// Fails with the store ids the project sells and the catalog lacks.
	await expect(sandbox.expectCatalog(products)).resolves.toBeUndefined()
})
//#endregion

it('writes what RevenueCat holds of a payer', async () => {
	//#region payer
	const email = 'ada@example.com'
	const ada = await User.create({ data: { email } }, asMaster)
	// Her App User ID: `deliver` posts her events, `cleanup` deletes her.
	expect(sandbox.customer(ada)).toBe(ada.id)
	// Where she buys in Web Billing's sandbox, with Stripe's test cards.
	expect(sandbox.purchaseUrl(ada)).toMatch(new RegExp(`/${ada.id}$`, 'u'))
	//#endregion
	//#region deliver
	await giftPremium(ada)
	await takeBackPremium(ada)
	// Her events, posted to the webhook once each, signed, then their jobs.
	await sandbox.deliver(test.url)
	expect(await Subscription.findMany({}, asMaster)).toMatchObject([
		{ store: 'promotional', givesAccess: false },
	])
	//#endregion
})
