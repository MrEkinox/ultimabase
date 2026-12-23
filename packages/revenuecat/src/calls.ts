// The calls an application's functions make (D-461, D-465 points 9 and 10),
// named as `stripe`'s where they do the same. Each reads what RevenueCat
// holds now, acts, then syncs the payer, so its rows show the change at
// once.
import { PublicError, Refused } from 'ultimabase'
import type { Subscription } from './api.ts'
import { cancelable, isRenewing, signedPortal } from './api.ts'
import { catalog } from './catalog-query.ts'
import { grant, spend } from './credits.ts'
import { payerRow } from './customer.ts'
import { M } from './models.ts'
import type { Billing, Running } from './running.ts'
import { clientOf, entitlementIdOf, runningOf } from './running.ts'
import { syncPayer } from './sync.ts'

type Payer = { readonly id: string }

/** What `revenueCat.portal` takes. */
export interface PortalArgs {
	readonly payer: Payer
	/** A subscription row's id, when the payer has several live ones. */
	readonly subscription?: string
}

/** What `revenueCat.cancelAtPeriodEnd` takes besides the payer. */
export interface CancelOptions {
	/** A subscription row's id: that one only, of the payer's. */
	readonly subscription?: string
}

/** What `revenueCat.grantEntitlement` takes. */
export interface GrantEntitlementArgs {
	readonly payer: Payer
	/** The entitlement's identifier in RevenueCat: `'pro'`. */
	readonly entitlement: string
	/** When the access ends; RevenueCat takes no grant without an end. */
	readonly until: Date
}

/** What `revenueCat.revokeEntitlement` takes. */
export interface RevokeEntitlementArgs {
	readonly payer: Payer
	readonly entitlement: string
}

/** The subscription model and the payer's row, or what refuses them. */
async function subscriptionModel(entry: string, payer: Payer) {
	const running = runningOf(entry)
	const model = running.subscription
	if (model === undefined) {
		throw new Error(`${entry} needs a model defineSubscription returned.`)
	}
	await payerRow(model.payer, payer.id)
	return { running, model }
}

/** RevenueCat's id of the payer's subscription row `id`, or `NOT_FOUND`. */
async function namedOf(
	model: Billing,
	payer: string,
	id: string | undefined,
): Promise<string | undefined> {
	if (id === undefined) return undefined
	const where = { id, payer: { is: { id: payer } } }
	const [row] = await model.queries.findMany({ where, take: 1 }, M)
	if (row !== undefined) return String(row['revenueCatId'])
	throw new PublicError(
		'NOT_FOUND',
		`No ${model.name} of the payer matches subscription.`,
		{ details: { model: model.name } },
	)
}

/** A subscription the payer pays for and still has: not a grant. */
const isLive = (one: Subscription): boolean =>
	one.gives_access && one.store !== 'promotional'

/**
 * Where the payer manages a subscription: a single-use Web Billing link,
 * its store's page, or null for a store that has none (D-461 point 1).
 */
export async function portal(args: PortalArgs): Promise<string | null> {
	const entry = 'revenueCat.portal'
	const { model } = await subscriptionModel(entry, args.payer)
	const client = clientOf(entry)
	const named = await namedOf(model, args.payer.id, args.subscription)
	// One in billing retry gives no access: its payer fixes the card there.
	const open = (await client.subscriptions(args.payer.id)).filter(
		(one) =>
			(isLive(one) || isRenewing(one)) &&
			(named === undefined || one.id === named),
	)
	const live = open.filter(isLive)
	const [one, other] = live.length > 0 ? live : open
	if (one === undefined) {
		throw new PublicError('NOT_SUBSCRIBED', 'The payer has no subscription.')
	}
	if (other !== undefined) {
		throw new Refused(
			`${entry}: the payer has several live subscriptions; name the one with subscription, a ${model.name} row’s id.`,
		)
	}
	if (!signedPortal.has(one.store)) return one.management_url
	return client.managementUrl(one.id)
}

/**
 * Ends the payer's renewing subscriptions, or the one `subscription` names,
 * at their period's end, with no refund; a payer with none changes nothing,
 * as with `stripe.cancelAtPeriodEnd`. One the App Store bills throws
 * `NOT_CANCELABLE` before any is canceled: only the payer can end it.
 */
export async function cancelAtPeriodEnd(
	payer: Payer,
	options: CancelOptions = {},
): Promise<void> {
	const entry = 'revenueCat.cancelAtPeriodEnd'
	const { model } = await subscriptionModel(entry, payer)
	const client = clientOf(entry)
	const named = await namedOf(model, payer.id, options.subscription)
	const renewing = (await client.subscriptions(payer.id)).filter(
		(one) => isRenewing(one) && (named === undefined || one.id === named),
	)
	const kept = renewing.find(({ store }) => !cancelable.has(store))
	if (kept !== undefined) {
		throw new PublicError(
			'NOT_CANCELABLE',
			`The payer's ${kept.store} subscription is canceled in its store, by the payer.`,
			{ details: { store: kept.store } },
		)
	}
	for (const one of renewing) await client.cancel(one.id)
	if (renewing.length > 0) await syncPayer(payer.id)
}

/**
 * Syncs the payer now, as the client returns from a purchase, without
 * waiting for the webhook (D-460 point 5).
 */
export async function sync(payer: Payer): Promise<void> {
	const running = runningOf('revenueCat.sync')
	if (running.payer === undefined) {
		throw new Error('revenueCat.sync needs a billing model.')
	}
	clientOf('revenueCat.sync')
	await payerRow(running.payer, payer.id)
	await syncPayer(payer.id)
}

/** The entitlement's id in RevenueCat, or a bug: one the project lacks. */
async function entitlementOf(
	running: Running,
	entry: string,
	key: string,
): Promise<string> {
	const id = await entitlementIdOf(running, clientOf(entry), key)
	if (id !== null) return id
	throw new TypeError(`${entry}: ${key} is no entitlement of the project.`)
}

/**
 * Gives the payer an entitlement until `until`, without a payment, through
 * RevenueCat's promotional entitlements (D-461 point 5). Its row's store is
 * `promotional`. A grant of it the payer holds is revoked first, as
 * RevenueCat would keep its end (D-468).
 */
export async function grantEntitlement(
	args: GrantEntitlementArgs,
): Promise<void> {
	const entry = 'revenueCat.grantEntitlement'
	const { until } = args
	if (!(until instanceof Date) || !(until.getTime() > Date.now())) {
		throw new TypeError(`${entry}: until is a Date to come.`)
	}
	const { running } = await subscriptionModel(entry, args.payer)
	const id = await entitlementOf(running, entry, args.entitlement)
	const client = clientOf(entry)
	const grants = async () =>
		(await client.subscriptions(args.payer.id)).filter(
			(one) =>
				one.store === 'promotional' &&
				one.gives_access &&
				one.entitlements.includes(args.entitlement),
		)
	if ((await grants()).length > 0) await client.revoke(args.payer.id, id)
	await client.grant(args.payer.id, id, until)
	// RevenueCat ignores some grants without an error (D-468 point 4).
	const given = (await grants()).some(
		(one) =>
			Math.abs((one.current_period_ends_at ?? 0) - until.getTime()) < 60_000,
	)
	await syncPayer(args.payer.id)
	if (!given) {
		throw new Error(
			`${entry}: RevenueCat ignored the grant of ${args.entitlement} until ${until.toISOString()}.`,
		)
	}
}

/** Takes back what `grantEntitlement` gave; a payment's access stays. */
export async function revokeEntitlement(
	args: RevokeEntitlementArgs,
): Promise<void> {
	const entry = 'revenueCat.revokeEntitlement'
	const { running } = await subscriptionModel(entry, args.payer)
	const id = await entitlementOf(running, entry, args.entitlement)
	await clientOf(entry).revoke(args.payer.id, id)
	await syncPayer(args.payer.id)
}

/** The running plugin, from the application's functions (D-461). */
export const revenueCat: {
	readonly portal: typeof portal
	readonly cancelAtPeriodEnd: typeof cancelAtPeriodEnd
	readonly sync: typeof sync
	readonly grant: typeof grant
	readonly spend: typeof spend
	readonly grantEntitlement: typeof grantEntitlement
	readonly revokeEntitlement: typeof revokeEntitlement
	readonly catalog: typeof catalog
} = {
	portal,
	cancelAtPeriodEnd,
	sync,
	grant,
	spend,
	grantEntitlement,
	revokeEntitlement,
	catalog,
}
