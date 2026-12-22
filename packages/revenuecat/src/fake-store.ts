// What a payer and a store do on the fake project (D-469): each call writes
// the record RevenueCat would hold and the event it would send, which agree
// on the product, the transaction and the price.
import { digitsOf } from './amounts.ts'
import type {
	Entitlement,
	Environment,
	EventBody,
	StoreProduct,
	Subscription,
} from './api.ts'
import { postNew } from './post-events.ts'
import type { FakeCustomer } from './testing.ts'

/** What `buy` takes. */
export interface FakeSale {
	/** What the payer pays, in the currency's smallest unit; 9.99 by default. */
	readonly amount?: number
	/** The payer's currency, `'USD'` by default. */
	readonly currency?: string
	/** The entitlements a subscription gives, by their keys; none by default. */
	readonly entitlements?: readonly string[]
	/** `'app_store'` by default. */
	readonly store?: string
	/** `'production'` by default. */
	readonly environment?: Environment
	/** A subscription's free trial: it pays nothing until `renew`. */
	readonly trial?: boolean
	/** The end of a subscription's period; 30 days from now by default. */
	readonly until?: Date
	/** How many a purchase buys; 1 by default. */
	readonly quantity?: number
}

/** What a test does on the fake project, as a payer and a store would. */
export interface FakeStore {
	/**
	 * Buys the project's product of this store id, `'pro_month'`; gives the
	 * id of the subscription or of the purchase.
	 */
	readonly buy: (
		payer: { readonly id: string },
		product: string,
		options?: FakeSale,
	) => string
	/** Pays a subscription's next period; a trial's end is its first payment. */
	readonly renew: (id: string) => void
	/** Stops a subscription's renewal: it gives access until its period's end. */
	readonly cancel: (id: string) => void
	/** Ends a subscription now. */
	readonly expire: (id: string) => void
	/** Refunds a purchase, or a subscription's latest payment and its access. */
	readonly refund: (id: string) => void
	/**
	 * Posts each event not posted yet to the application at `url`, signed;
	 * `runJobs` then runs their jobs.
	 */
	readonly deliver: (url: string, path?: string) => Promise<void>
}

/** What the fake remembers of a sale. */
interface Sold {
	readonly payer: string
	readonly product: string
	readonly price: number
	readonly currency: string
	/** A period's length. */
	readonly length: number
	readonly payments: number
	readonly trial: boolean
}

/** Where a payer manages what a store bills; RevenueCat has no other. */
const pages: Readonly<Record<string, string>> = {
	app_store: 'https://apps.apple.com/account/subscriptions',
	play_store: 'https://play.google.com/store/account/subscriptions',
}

const day = 24 * 60 * 60 * 1000

/** A price in both currencies: the fake converts none. */
const priced = (price: number): EventBody => ({
	price,
	price_in_purchased_currency: price,
})

/** What an ended subscription becomes. */
const ended = (): Partial<Subscription> => ({
	status: 'expired',
	gives_access: false,
	auto_renewal_status: 'will_not_renew',
	ends_at: Date.now(),
})

/** The project a store sells for. */
interface Project {
	readonly products: readonly StoreProduct[]
	readonly entitlements: readonly Entitlement[]
	readonly customers: ReadonlyMap<string, FakeCustomer>
	readonly customer: (id: string) => FakeCustomer
	readonly webhookSecret: string
}

/** The fake project's store. */
export function fakeStore(project: Project): FakeStore {
	const sales = new Map<string, Sold>()
	const posted = new Set<string>()
	let events = 0

	const productOf = (id: string): StoreProduct => {
		const found = project.products.find((one) => one.store_identifier === id)
		if (found !== undefined) return found
		throw new Error(
			`The fake project has no product ${id}: add it to products.`,
		)
	}
	const transactionOf = (id: string, { payments }: Sold) =>
		`tx_${id}_${String(payments)}`
	const send = (
		sold: Sold,
		record: { readonly environment: Environment; readonly store: string },
		type: string,
		body: EventBody,
	) => {
		events += 1
		project.customer(sold.payer).events.push({
			id: `evt_fake_${String(events)}`,
			type,
			body: {
				app_user_id: sold.payer,
				environment: record.environment.toUpperCase(),
				store: record.store.toUpperCase(),
				product_id: sold.product,
				period_type: sold.trial ? 'TRIAL' : 'NORMAL',
				currency: sold.currency,
				...body,
			},
		})
	}
	const soldOf = (id: string): Sold => {
		const sold = sales.get(id)
		if (sold !== undefined) return sold
		throw new Error(`${id} was not bought with the fake project's buy.`)
	}
	/** Changes the subscription `id`; gives it as it is after. */
	const change = (
		id: string,
		sold: Sold,
		changes: (held: Subscription) => Partial<Subscription>,
	): Subscription => {
		const { subscriptions } = project.customer(sold.payer)
		const at = subscriptions.findIndex((one) => one.id === id)
		const held = subscriptions[at]
		if (held === undefined) throw new Error(`${id} is not a subscription.`)
		const next = { ...held, ...changes(held) }
		subscriptions[at] = next
		return next
	}

	return {
		buy: (payer, product, options = {}) => {
			const { id: product_id, type } = productOf(product)
			const {
				currency: code = 'USD',
				entitlements = [],
				store = 'app_store',
				environment = 'production',
				trial = false,
			} = options
			const currency = code.toUpperCase()
			const digits = digitsOf(currency)
			if (digits === null) throw new Error(`${code} is not a currency.`)
			for (const key of entitlements) {
				if (project.entitlements.some((one) => one.lookup_key === key)) continue
				throw new Error(
					`The fake project has no entitlement ${key}: add it to entitlements.`,
				)
			}
			const now = Date.now()
			const end = options.until?.getTime() ?? now + 30 * day
			const recurring = type === 'subscription'
			const sold: Sold = {
				payer: payer.id,
				product,
				price:
					options.amount === undefined ? 9.99 : options.amount / 10 ** digits,
				currency,
				length: end - now,
				payments: 1,
				trial: recurring && trial,
			}
			const id = `${recurring ? 'sub' : 'pur'}_fake_${String(sales.size + 1)}`
			const transaction = transactionOf(id, sold)
			sales.set(id, sold)
			const common = {
				id,
				customer_id: payer.id,
				product_id,
				environment,
				store,
			}
			const held = project.customer(payer.id)
			if (recurring) {
				held.subscriptions.push({
					...common,
					starts_at: now,
					current_period_ends_at: end,
					ends_at: null,
					gives_access: true,
					auto_renewal_status: 'will_renew',
					status: trial ? 'trialing' : 'active',
					entitlements,
					store_subscription_identifier: transaction,
					next_product_id: null,
					management_url: pages[store] ?? null,
				})
			} else {
				held.purchases.push({
					...common,
					purchased_at: now,
					quantity: options.quantity ?? 1,
					status: 'owned',
					store_purchase_identifier: transaction,
				})
			}
			const kind = recurring ? 'INITIAL_PURCHASE' : 'NON_RENEWING_PURCHASE'
			send(sold, common, kind, {
				...priced(sold.trial ? 0 : sold.price),
				transaction_id: transaction,
				purchased_at_ms: now,
			})
			return id
		},
		renew: (id) => {
			const before = soldOf(id)
			const payments = before.payments + 1
			const transaction = transactionOf(id, { ...before, payments })
			const one = change(id, before, (held) => ({
				product_id: held.next_product_id ?? held.product_id,
				next_product_id: null,
				status: 'active',
				gives_access: true,
				auto_renewal_status: 'will_renew',
				current_period_ends_at:
					(held.current_period_ends_at ?? Date.now()) + before.length,
				ends_at: null,
				store_subscription_identifier: transaction,
			}))
			const product =
				project.products.find((held) => held.id === one.product_id)
					?.store_identifier ?? before.product
			const sold = { ...before, product, payments, trial: false }
			sales.set(id, sold)
			send(sold, one, 'RENEWAL', {
				...priced(sold.price),
				transaction_id: transaction,
				purchased_at_ms: Date.now(),
			})
		},
		cancel: (id) => {
			const sold = soldOf(id)
			const one = change(id, sold, (held) => ({
				auto_renewal_status: 'will_not_renew',
				ends_at: held.current_period_ends_at,
			}))
			send(sold, one, 'CANCELLATION', {
				...priced(0),
				cancel_reason: 'UNSUBSCRIBE',
				transaction_id: transactionOf(id, sold),
			})
		},
		expire: (id) => {
			const sold = soldOf(id)
			const one = change(id, sold, ended)
			send(sold, one, 'EXPIRATION', {
				...priced(0),
				transaction_id: transactionOf(id, sold),
			})
		},
		refund: (id) => {
			const sold = soldOf(id)
			if (sold.trial) throw new Error(`${id} is in its trial: it paid nothing.`)
			const { purchases } = project.customer(sold.payer)
			const at = purchases.findIndex((one) => one.id === id)
			const bought = purchases[at]
			if (bought !== undefined) {
				purchases[at] = { ...bought, status: 'refunded' }
			}
			const one = bought ?? change(id, sold, ended)
			send(sold, one, 'CANCELLATION', {
				...priced(-sold.price),
				cancel_reason: 'CUSTOMER_SUPPORT',
				transaction_id: transactionOf(id, sold),
			})
		},
		deliver: async (url, path) => {
			const signed = { secret: project.webhookSecret, path }
			for (const { events: held } of project.customers.values()) {
				await postNew(held, posted, url, signed)
			}
		},
	}
}
