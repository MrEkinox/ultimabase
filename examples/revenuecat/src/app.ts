// The application: an HTTP API on the in-memory database. It sells what
// `src/catalog.ts` declares in the stores; RevenueCat's events reach it on
// its webhook, and its jobs write what RevenueCat holds to the models.
import { httpPlugin } from '@ultimabase/http'
import { jobsPlugin } from '@ultimabase/jobs'
import { revenueCatPlugin } from '@ultimabase/revenuecat'
import { defineApp, memory } from 'ultimabase'
import {
	Balance,
	CreditHistory,
	Purchase,
	Subscription,
	User,
} from './models.ts'
import { products, projectId } from './revenuecat.ts'
import { syncPurchases } from './shop.ts'

//#region plugin
const secret = process.env['REVENUECAT_SECRET_KEY']
const webhook = process.env['REVENUECAT_WEBHOOK_SECRET']

const payments = revenueCatPlugin({
	projectId,
	// Without them, the application starts and payments are unavailable.
	keys: secret && webhook ? { secret, webhook } : undefined,
	products,
	// The default: RevenueCat posts its events here.
	webhookPath: '/webhooks/revenuecat',
	// Adds the public query `revenueCatCatalog`, for a shop page.
	catalog: true,
})
//#endregion

//#region app
export const app = defineApp({
	// Kept in memory, so the example needs no database.
	database: memory(),
	// Listens on PORT, or 3000; runs each RevenueCat event's job, and the
	// hourly sync, which catches the events the webhook missed.
	plugins: [httpPlugin(), jobsPlugin({ jobs: [] }), payments],
	models: [User, Subscription, Purchase, Balance, CreditHistory],
	functions: [syncPurchases],
})
//#endregion
