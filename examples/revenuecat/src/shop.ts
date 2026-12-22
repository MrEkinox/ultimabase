// The server code that sells: the app buys in its store through RevenueCat's
// SDK, then asks the server to sync; a user manages a subscription in its
// store, has it ended by the server, gets an access without paying, and
// spends the gems a payment or the application gave.
import { isAuthenticated, signedInRun } from '@ultimabase/auth'
import { revenueCat } from '@ultimabase/revenuecat'
import type { Identity } from 'ultimabase'
import { defineFunction } from 'ultimabase'
import { gems } from './catalog.ts'
import { CreditHistory, Subscription } from './models.ts'

type Payer = { readonly id: string }

//#region sync
// Called by the app once the SDK's purchase resolved: the rows and the
// credits are there before RevenueCat's event reaches the webhook.
export const syncPurchases = defineFunction({
	name: 'syncPurchases',
	run: signedInRun(async ({ user }) => revenueCat.sync(user)),
}).with({ access: isAuthenticated })
//#endregion

//#region portal
/**
 * Where `user` manages their subscription: a Web Billing link, the store's
 * page, or null for a store that has none.
 */
export const managePage = (user: Payer) => revenueCat.portal({ payer: user })

/** The same, for one of the subscriptions of a user who holds several. */
export const manageOne = (user: Payer, subscription: string) =>
	revenueCat.portal({ payer: user, subscription })
//#endregion

//#region cancel
/**
 * Ends `user`'s renewing subscriptions with the period they paid, as a ban
 * does: `NOT_CANCELABLE` for one the App Store bills, which only the payer
 * can end. Call it once the ban is written.
 */
export const endSubscriptions = (user: Payer) =>
	revenueCat.cancelAtPeriodEnd(user)

/** Ends one of `user`'s subscriptions, a `Subscription` row's id. */
export const endOne = (user: Payer, subscription: string) =>
	revenueCat.cancelAtPeriodEnd(user, { subscription })
//#endregion

//#region entitlement
/** A week of `premium` for `user`, without a payment. */
export const giftPremium = (user: Payer) =>
	revenueCat.grantEntitlement({
		payer: user,
		entitlement: 'premium',
		until: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
	})

/** Takes the gift back; a paid access stays. */
export const takeBackPremium = (user: Payer) =>
	revenueCat.revokeEntitlement({ payer: user, entitlement: 'premium' })
//#endregion

//#region grant
/** 50 gems for a new user, without a payment. */
export const welcome = (user: Payer) =>
	revenueCat.grant(user, gems(50), { reason: 'welcome' })
//#endregion

//#region spend
/** Spends 100 of `user`'s gems: `NOT_ENOUGH_CREDITS` when they lack them. */
export const boost = (user: Payer) =>
	revenueCat.spend(user, gems(100), { reason: 'boost' })
//#endregion

//#region catalog
/** The shop page's products: keys, price names and credits, no amounts. */
export const shopPage = () => revenueCat.catalog()
//#endregion

//#region money
/** An amount in its currency's smallest unit, as `£9.99` or `¥1,200`. */
const money = (amount: number, currency: string) => {
	const format = new Intl.NumberFormat('en', { style: 'currency', currency })
	const digits = format.resolvedOptions().maximumFractionDigits ?? 2
	return format.format(amount / 10 ** digits)
}
//#endregion

//#region page
/**
 * The account page of a function's `caller`: each subscription as they
 * paid it, in their currency, and the moves of their gems.
 */
export async function account(caller: Identity) {
	const as = { as: caller }
	const plans = await Subscription.findMany({}, as)
	const moves = await CreditHistory.findMany(
		{ orderBy: { createdAt: 'desc' } },
		as,
	)
	return {
		plans: plans.map(({ product, price, amount, currency, status }) =>
			amount === null || currency === null
				? `${String(product)}: ${status}`
				: `${String(product)} ${String(price)}, ${money(amount, currency)}: ${status}`,
		),
		moves: moves.map(({ change, reason }) => `${change} ${reason}`),
	}
}
//#endregion
