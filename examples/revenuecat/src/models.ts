// The users, and what they pay: the plugin writes the four billing models
// from what RevenueCat holds; the application reads them, each user its own.
import { isOwner } from '@ultimabase/auth'
import {
	defineBalance,
	defineCreditHistory,
	definePurchase,
	defineSubscription,
} from '@ultimabase/revenuecat'
import { defineEnum, defineModel } from 'ultimabase'

//#region payer
// The payer: its id is the App User ID the app's SDK logs in with.
export const User = defineModel({
	name: 'User',
	fields: (f) => ({ email: f.string({ unique: true }) }),
})
//#endregion

//#region enums
// The catalog's keys and price names, and the project's entitlements, so a
// row's values are typed: the plugin refuses at start an enum that misses
// one of the catalog.
export const Plan = defineEnum('Plan', ['pro'])
export const Period = defineEnum('Period', ['monthly', 'yearly'])
export const Pack = defineEnum('Pack', ['gems500', 'lifetime'])
export const Access = defineEnum('Access', ['premium'])
//#endregion

//#region models
// A row a subscription, or an access `grantEntitlement` gave.
export const Subscription = defineSubscription({
	name: 'Subscription',
	payer: () => User,
	product: Plan,
	price: Period,
	entitlements: Access,
}).with({ access: { read: isOwner('payer') } })
// A row a product paid once, refunds included.
export const Purchase = definePurchase({
	name: 'Purchase',
	payer: () => User,
	product: Pack,
}).with({ access: { read: isOwner('payer') } })
//#endregion

//#region credits
// A row a credit a user holds: the gems given, less those spent.
export const Balance = defineBalance({
	name: 'Balance',
	owner: () => User,
}).with({ access: { read: isOwner('owner') } })
// A row a move of credits: given, spent or taken back, and why.
export const CreditHistory = defineCreditHistory({
	name: 'CreditHistory',
	owner: () => User,
}).with({ access: { read: isOwner('owner') } })
//#endregion
