// `stripe.checkout`, `stripe.portal` and `stripe.syncCheckout` (D-371 point
// 3, D-373 points 7 and 8): the server calls an application's functions make.
// Each runs under the payer's customer lock and expires the Checkouts the
// payer left open, so two tabs cannot both pay.
import { PublicError, Refused } from 'ultimabase'
import type { Gateway } from './accounts.ts'
import type { PortalFlow } from './billing-gateway.ts'
import { liveStatuses, Missing } from './billing-gateway.ts'
import type { Customer } from './customer.ts'
import {
	customerRow,
	ensureCustomer,
	locked,
	payerRow,
	renewed,
} from './customer.ts'
import { M, StripeCustomer } from './models.ts'
import type { Amount } from './amounts.ts'
import {
	checkoutCurrency,
	checkSold,
	severalCurrencies,
} from './checkout-currency.ts'
import type { Product, SubscriptionProduct } from './product.ts'
import type { Billing, Row, Running } from './running.ts'
import { runningOf, stripeOf } from './running.ts'
import { grant, spend } from './credits.ts'
import { catalog } from './catalog-query.ts'
import type { Texts } from './locale.ts'
import { canonical, checkoutLocales, localized, pageLocale } from './locale.ts'
import { syncCustomer } from './sync.ts'
import { cancelAtPeriodEnd } from './cancel.ts'

type Payer = { readonly id: string }
/** A product's price names: `'monthly' | 'yearly'`. */
type PriceOf<P> =
	P extends SubscriptionProduct<string, infer N, Amount> ? N : never
/** A subscription product, its amounts in one currency or several. */
type Subscribable = SubscriptionProduct<string, string, Amount>

/** What `stripe.checkout` takes (D-373 point 7). */
export interface CheckoutArgs<P extends Product<Amount> = Product<Amount>> {
	/** The payer's row, as `{ id }`. */
	readonly payer: Payer
	readonly product: P
	/** One of a subscription product's prices; its only one by default. */
	readonly price?: PriceOf<P>
	/** 1 by default. */
	readonly quantity?: number
	/** Days of trial, 0 for none; the price's on a first subscription by default (D-391). */
	readonly trialDays?: number
	/**
	 * A checkbox the payer must tick to accept the account's terms, with
	 * `acceptance` in place of Stripe's text: Markdown, up to 1,200 characters,
	 * or such texts by locale, the page's language picking one (D-390).
	 */
	readonly terms?: boolean | { readonly acceptance: string | Texts }
	readonly promotionCodes?: boolean
	/**
	 * The page's currency, as `gbp`; Stripe picks the payer's own by default. A
	 * product not sold in it is paid in the default one (D-471).
	 */
	readonly currency?: string
	/** Where Stripe sends the payer back; `{CHECKOUT_SESSION_ID}` is replaced. */
	readonly successUrl: string
	readonly cancelUrl: string
	readonly metadata?: Readonly<Record<string, string>>
}

/**
 * What `stripe.portal` takes (D-373 point 8, D-394): `open` names the page
 * the portal opens on, its home without one.
 */
export type PortalArgs<P extends Subscribable = Subscribable> = {
	readonly payer: Payer
	/** The portal option's `returnUrl` by default. */
	readonly returnUrl?: string
} & (
	| { readonly open?: undefined }
	/** The form that changes the payer's payment method (D-389). */
	| { readonly open: 'paymentMethod' }
	/** The confirmation of a cancellation. */
	| { readonly open: 'cancel'; readonly subscription?: string }
	/**
	 * The confirmation of a move to `product` and `price`; without them, the
	 * plan picker of the payer's subscription (D-403).
	 */
	| ({
			readonly open: 'change'
			/** The subscription row's id, when the payer has several live ones. */
			readonly subscription?: string
	  } & (
			| { readonly product: P; readonly price: PriceOf<P> }
			| { readonly product?: undefined; readonly price?: undefined }
	  ))
)

/** The catalog's product, or a bug: a product the plugin was not given. */
function catalogued(
	running: Running,
	product: Product<Amount>,
): Product<Amount> {
	if (running.products.get(product.key) === product) return product
	throw new Error(`${product.key} is not in stripePlugin's products.`)
}

/** The price's lookup key (D-372 point 3), and its amount. */
function priceOf(
	product: Product<Amount>,
	price: string | undefined,
): { readonly key: string; readonly amount: Amount } {
	if (!('prices' in product)) {
		return { key: product.key, amount: product.price.amount }
	}
	const names = Object.keys(product.prices)
	const [only] = names
	const name = price ?? (names.length === 1 ? only : undefined)
	const found =
		name !== undefined && names.includes(name)
			? product.prices[name]
			: undefined
	if (name === undefined || found === undefined) {
		throw new TypeError(`${product.key}'s price is one of ${names.join(', ')}.`)
	}
	return { key: `${product.key}.${name}`, amount: found.amount }
}

/** The trial a price declares, if the payer never subscribed (D-391). */
async function firstTrial(
	model: Billing,
	payer: Payer,
	product: Product<Amount>,
	key: string,
): Promise<number> {
	const name = key.slice(product.key.length + 1)
	const days = 'prices' in product ? product.prices[name]?.trialDays : undefined
	if (days === undefined) return 0
	const where = { payer: { is: { id: payer.id } } }
	const [had] = await model.queries.findMany({ where, take: 1 }, M)
	return had === undefined ? days : 0
}

/** The model naming the payers of a product: who the customer is for. */
function billingOf(running: Running, product: Product<Amount>): Billing {
	const billing =
		'prices' in product
			? running.subscription
			: (running.purchase ?? running.balance)
	if (billing !== undefined) return billing
	throw new Error(
		`${product.key} needs a model definePurchase returned, to record its payments.`,
	)
}

/**
 * Runs `run` with the payer's customer at Stripe, under its lock; a customer
 * deleted at Stripe is created again.
 */
async function withCustomer<R>(
	billing: Billing,
	payer: Payer,
	run: (
		gateway: Gateway,
		customerId: string,
		locale: string | null,
	) => Promise<R>,
): Promise<R> {
	const { gateway } = stripeOf('stripe')
	const read = await payerRow(billing.payer, payer.id)
	const held = await customerRow(billing.payer.name, payer.id)
	const done = await locked(held.id, async (row) => {
		const attempt = async (current: Customer): Promise<R> => {
			const {
				row: saved,
				stripeId,
				profile,
			} = await ensureCustomer(current, read)
			try {
				return await run(gateway, stripeId, profile.locale ?? null)
			} catch (error) {
				if (!(error instanceof Missing) || current !== row) throw error
				return attempt(await renewed(saved))
			}
		}
		return { value: await attempt(row) }
	})
	if (done === undefined) throw new Error('The payer’s customer was closed.')
	return done.value
}

const checkPositive = (name: string, value: number | undefined): void => {
	if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) {
		throw new TypeError(`stripe.checkout: ${name} is a positive integer.`)
	}
}

/** The terms checkbox's texts by locale, as Stripe takes them (D-383, D-390). */
function termsOf(
	terms: CheckoutArgs['terms'],
): { readonly acceptance: Texts | null } | null {
	if (terms === undefined || terms === false) return null
	if (terms === true) return { acceptance: null }
	const { acceptance } = terms
	const texts =
		typeof acceptance === 'string' ? { default: acceptance } : acceptance
	for (const [key, text] of Object.entries(texts)) {
		if (key !== 'default' && canonical(key) !== key) {
			throw new TypeError(
				`stripe.checkout: terms.acceptance's key '${key}' is not a canonical locale, such as 'fr' or 'pt-BR'.`,
			)
		}
		if (text.trim() === '' || text.length > 1200) {
			throw new TypeError(
				'stripe.checkout: terms.acceptance is a text of 1 to 1,200 characters.',
			)
		}
	}
	return { acceptance: texts }
}

/** Opens a Checkout for the payer and returns its URL. */
export async function checkout<const P extends Product<Amount>>(
	args: CheckoutArgs<P>,
): Promise<string> {
	const running = runningOf('stripe.checkout')
	stripeOf('stripe.checkout')
	const product = catalogued(running, args.product)
	const { key, amount } = priceOf(product, args.price)
	checkSold(running.catalog, args.currency)
	checkPositive('quantity', args.quantity)
	if (args.trialDays !== 0) checkPositive('trialDays', args.trialDays)
	const terms = termsOf(args.terms)
	const subscribing = 'prices' in product
	const model = billingOf(running, product)
	return withCustomer(
		model,
		args.payer,
		async (gateway, customerId, locale) => {
			await gateway.expireCheckouts(customerId)
			const trial =
				args.trialDays ?? (await firstTrial(model, args.payer, product, key))
			const { oneSubscription, catalog: sold } = running
			const { subscriptions } =
				subscribing && (oneSubscription || severalCurrencies(sold))
					? await gateway.readCustomer(customerId, { payments: false })
					: { subscriptions: [] }
			const live = subscriptions.find(({ status }) =>
				liveStatuses.includes(status),
			)
			if (oneSubscription && live !== undefined) {
				throw new PublicError(
					'ALREADY_SUBSCRIBED',
					'The payer already has a subscription.',
				)
			}
			return gateway.openCheckout({
				customerId,
				reference: args.payer.id,
				mode: subscribing ? 'subscription' : 'payment',
				product: product.key,
				lookupKey: key,
				quantity: args.quantity ?? 1,
				trialDays: subscribing && trial > 0 ? trial : null,
				terms: terms && {
					acceptance:
						terms.acceptance &&
						localized(terms.acceptance, pageLocale(locale, checkoutLocales)),
				},
				promotionCodes: args.promotionCodes ?? false,
				successUrl: args.successUrl,
				cancelUrl: args.cancelUrl,
				metadata: args.metadata ?? {},
				locale,
				currency: checkoutCurrency(sold, amount, args.currency, live),
			})
		},
	)
}

/**
 * The payer's subscription a deep link is about, or `NOT_SUBSCRIBED`; the
 * code names one with `subscription` when the payer has several.
 */
async function subscriptionOf(
	model: Billing,
	payer: Payer,
	id: string | undefined,
): Promise<Row> {
	const where = {
		payer: { is: { id: payer.id } },
		status: { in: liveStatuses },
		...(id === undefined ? {} : { id }),
	}
	const live = await model.queries.findMany({ where, take: 2 }, M)
	const [one, other] = live
	if (one === undefined) {
		throw new PublicError('NOT_SUBSCRIBED', 'The payer has no subscription.')
	}
	if (other !== undefined) {
		throw new Refused(
			`stripe.portal: the payer has several live subscriptions; name the one with subscription, a ${model.name} row’s id.`,
		)
	}
	return one
}

/** The portal's flow for the arguments. */
async function flowOf(
	running: Running,
	model: Billing,
	args: PortalArgs,
): Promise<PortalFlow> {
	const page: unknown = args.open
	switch (args.open) {
		case undefined:
			return { kind: 'home' }
		case 'paymentMethod':
			return { kind: 'paymentMethod' }
		case 'cancel': {
			const row = await subscriptionOf(model, args.payer, args.subscription)
			return { kind: 'cancel', subscriptionId: String(row['stripeId']) }
		}
		case 'change': {
			if (args.product === undefined && args.price !== undefined) {
				throw new TypeError(
					'stripe.portal: price is a price of product; give product too.',
				)
			}
			const lookup =
				args.product === undefined
					? undefined
					: priceOf(catalogued(running, args.product), args.price).key
			const row = await subscriptionOf(model, args.payer, args.subscription)
			const subscriptionId = String(row['stripeId'])
			return lookup === undefined
				? { kind: 'change', subscriptionId }
				: { kind: 'change', subscriptionId, lookupKey: lookup }
		}
		default:
			throw new TypeError(
				`stripe.portal opens change, cancel or paymentMethod, not ${String(page)}.`,
			)
	}
}

/** Opens the payer's customer portal, or one change's confirmation. */
export async function portal<const P extends Subscribable>(
	args: PortalArgs<P>,
): Promise<string> {
	const running = runningOf('stripe.portal')
	const { gateway } = stripeOf('stripe.portal')
	const model = running.subscription
	if (model === undefined) {
		throw new Error('stripe.portal needs a model defineSubscription returned.')
	}
	const flow = await flowOf(running, model, args)
	if (running.portal === undefined)
		running.portal = (await gateway.readCatalog()).portal?.id ?? null
	const configuration = running.portal
	const returnUrl = args.returnUrl ?? running.catalog.portal.returnUrl
	return withCustomer(model, args.payer, async (_, customerId, locale) =>
		gateway.openPortal({ customerId, configuration, returnUrl, flow, locale }),
	)
}

/**
 * Syncs the payer's Checkout `sessionId` when the client comes back, without
 * waiting for the webhook; `NOT_FOUND` for another payer's.
 */
export async function syncCheckout(
	sessionId: string,
	payer: Payer,
): Promise<void> {
	const { gateway } = stripeOf('stripe.syncCheckout')
	const customerId = await gateway.checkoutCustomer(sessionId)
	const row =
		customerId === null
			? null
			: await StripeCustomer.findUnique({ where: { stripeId: customerId } }, M)
	if (row === null || row.payer !== payer.id) {
		throw new PublicError('NOT_FOUND', 'No Checkout of the payer matches.')
	}
	await syncCustomer(row.id)
}

/** The running plugin, from the application's functions (D-371 point 3). */
export const stripe: {
	readonly checkout: typeof checkout
	readonly portal: typeof portal
	readonly syncCheckout: typeof syncCheckout
	readonly grant: typeof grant
	readonly spend: typeof spend
	readonly catalog: typeof catalog
	readonly cancelAtPeriodEnd: typeof cancelAtPeriodEnd
} = { checkout, portal, syncCheckout, grant, spend, catalog, cancelAtPeriodEnd }
