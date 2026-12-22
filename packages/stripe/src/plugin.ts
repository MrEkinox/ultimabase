// `stripePlugin(options)` (D-371): the webhook, the jobs, the billing
// models' hooks, and at start the checks of D-372 point 5 and the catalog
// compared with Stripe, applied in development with a test key.
import type { Http } from '@ultimabase/http'
import { httpPlugin } from '@ultimabase/http'
import type { Jobs } from '@ultimabase/jobs'
import { jobsPlugin } from '@ultimabase/jobs'
import type {
	Caller,
	ExposedModel,
	Logger,
	PluginOf,
	PluginTypes,
	UseOf,
} from 'ultimabase'
import { definePlugin, isMaster, PublicError, Refused } from 'ultimabase'
import manifest from '../package.json' with { type: 'json' }
import { findLedger, holdLedger } from '@ultimabase/credits/internal'
import { gatewayOf } from './accounts.ts'
import { catalogOf } from './apply.ts'
import type { CustomerProfile } from './billing-gateway.ts'
import type { Catalog } from './catalog.ts'
import { applyCatalog, planCatalog } from './catalog.ts'
import { describeStep } from './describe.ts'
import { checkEnums } from './enums.ts'
import { stripeClient } from './gateway.ts'
import { closeJob, stripeJobs } from './jobs.ts'
import { checkSecret, isLive, ownKeys } from './keys.ts'
import type { Declared, Kind } from './kinds.ts'
import { billingModels, buildingKind } from './kinds.ts'
import { catalogFunctions } from './catalog-query.ts'
import { M, StripeCustomer, StripeEvent, StripeScan } from './models.ts'
import type { PortalOptions } from './portal.ts'
import type { Amount } from './amounts.ts'
import type { Product } from './product.ts'
import { profileChanged } from './profile.ts'
import type { Billing, Running } from './running.ts'
import { rowsOf, runningOf, useRunning } from './running.ts'
import { webhookRoutes } from './webhook.ts'
import type { RiskOptions } from './risk.ts'
import { riskOptionsOf } from './risk.ts'

/** What `stripePlugin` takes (D-371 point 2). */
export interface StripeOptions {
	/** `undefined`: the application starts, and payments are unavailable. */
	readonly keys:
		{ readonly secret: string; readonly webhook: string } | undefined
	/** The default currency, in lowercase: a number is an amount in `eur`. */
	readonly currency: string
	/** `'inclusive'`, by default, when the amounts include the taxes. */
	readonly taxBehavior?: 'inclusive' | 'exclusive'
	readonly products: readonly Product<Amount>[]
	readonly portal: PortalOptions
	/**
	 * What Stripe shows of a payer, from its row: type the parameter with the
	 * payer's record, `(user: UserRecord) => ({ email: user.email })`.
	 */
	readonly customer?: (payer: never) => CustomerProfile
	/** `/webhooks/stripe` by default. */
	readonly webhookPath?: string
	/** One live subscription per payer (D-373 point 6). */
	readonly oneSubscription?: boolean
	/** What a payment at risk does to its payer's subscriptions (D-388). */
	readonly risk?: RiskOptions
	/** `true` adds the public query `stripeCatalog` (D-392). */
	readonly catalog?: boolean
}

/** The Stripe plugin's types (D-57). */
export interface Stripe extends PluginTypes {
	readonly name: 'stripe'
	readonly appOptions: StripeOptions
	readonly requires: Http | Jobs
	readonly errors:
		| 'PAYMENT_UNAVAILABLE'
		| 'ALREADY_SUBSCRIBED'
		| 'NOT_SUBSCRIBED'
		| 'NOT_ENOUGH_CREDITS'
		| 'CURRENCY_NOT_SOLD'
		| 'CURRENCY_MISMATCH'
}

const entry = 'stripePlugin'
const optionKeys = [
	'keys',
	'currency',
	'taxBehavior',
	'products',
	'portal',
	'customer',
	'webhookPath',
	'oneSubscription',
	'risk',
	'catalog',
]
const names = {
	subscription: 'defineSubscription',
	purchase: 'definePurchase',
	balance: 'defineBalance',
	history: 'defineCreditHistory',
}

/** The keys, refused when one of them is unset. */
function keysOf(keys: unknown): StripeOptions['keys'] {
	if (keys === undefined) return undefined
	ownKeys(`${entry}'s keys`, keys, ['secret', 'webhook'])
	const secret: unknown = Reflect.get(keys, 'secret')
	const webhook: unknown = Reflect.get(keys, 'webhook')
	checkSecret(`${entry}: keys.secret`, secret)
	if (typeof webhook !== 'string' || !webhook.startsWith('whsec_')) {
		throw new Refused(`${entry}: keys.webhook is the signing secret, whsec_….`)
	}
	return { secret, webhook }
}

/** The one model of `kind` among the application's, with its payer's. */
function billingOf(
	models: readonly ExposedModel[],
	kind: Kind,
): Billing | undefined {
	if (kind === 'balance' || kind === 'history') {
		// Any package's `defineBalance` returned it (D-462).
		const found = findLedger(models, kind)
		return found === undefined
			? undefined
			: billingFrom(found.model, found.owner)
	}
	const own = models.flatMap((model) => {
		const declared = billingModels.get(model.queries)
		return declared?.kind === kind ? [{ model, declared }] : []
	})
	const [first, second] = own
	if (second !== undefined) {
		throw new Refused(
			`models lists two models ${names[kind]} returned: an application has one.`,
		)
	}
	if (first === undefined) return undefined
	const { schema, writeRules } = first.model
	if (writeRules.some((operation) => operation !== 'delete')) {
		throw new Refused(
			`${schema.name}: only the Stripe plugin creates and updates it, so its access has no create, update or write rule, as { read: … }.`,
		)
	}
	const target = first.declared.payer()
	const payer = models.find(({ queries }) => queries === target)
	// The kernel refuses a relation to a model the application lacks.
	if (payer === undefined)
		throw new TypeError(`${schema.name}'s payer is unknown.`)
	// A payer at Stripe: its hook pushes a changed profile (D-385).
	if (!payer.used) {
		throw new Refused(
			`${payer.schema.name} pays at Stripe: add stripePayer() to its use.`,
		)
	}
	return billingFrom(first.model, payer, first.declared)
}

const billingFrom = (
	model: ExposedModel,
	payer: ExposedModel,
	declared?: Declared,
): Billing => ({
	name: model.schema.name,
	queries: rowsOf(model.queries),
	payer: { name: payer.schema.name, queries: rowsOf(payer.queries) },
	enums: declared?.enums ?? {},
	ownCurrency: declared?.ownCurrency() ?? false,
})

type Models = Pick<Running, 'subscription' | 'purchase' | 'balance' | 'history'>

/** Whether a product gives credits, by its price or with each of its prices. */
const givesCredits = (product: Product<Amount>): boolean =>
	'prices' in product
		? Object.values(product.prices).some(({ gives = [] }) => gives.length > 0)
		: product.gives.length > 0

/**
 * Refuses a product no model records, and credits without their history
 * (D-372 point 5, D-374 point 1, D-377 point 2).
 */
function checkModels(
	products: readonly Product<Amount>[],
	models: Models,
): void {
	const { subscription, purchase, balance, history } = models
	for (const other of [purchase, history]) {
		if (other && balance && other.payer.name !== balance.payer.name) {
			throw new Refused(
				`${balance.name}'s owner and ${other.name}'s ${other === purchase ? 'payer' : 'owner'} are one model.`,
			)
		}
	}
	if (balance && !history) {
		throw new Refused(
			`${balance.name} needs its history: declare it with defineCreditHistory.`,
		)
	}
	for (const product of products) {
		if ('prices' in product && subscription === undefined) {
			throw new Refused(
				`${product.key} is a subscription: declare its model with defineSubscription.`,
			)
		}
		if (givesCredits(product) && !balance) {
			throw new Refused(
				`${product.key} gives credits: declare their model with defineBalance.`,
			)
		}
	}
}

/**
 * Compares the catalog with Stripe: applied with `NODE_ENV=development` and
 * a test key, otherwise each difference is logged (D-372 point 4).
 */
async function compare(running: Running, logger: Logger): Promise<void> {
	const { stripe, catalog } = running
	if (stripe === undefined) return
	const { gateway, live } = stripe
	try {
		const state = await gateway.readCatalog()
		const steps = planCatalog(catalog, state)
		if (steps.length === 0) return
		const changes = steps.map((step) => describeStep(step, catalog.currency))
		if (process.env['NODE_ENV'] !== 'development' || live) {
			logger.warn(
				{ changes },
				'The Stripe catalog differs from the code: apply it with applyStripeCatalog.',
			)
			return
		}
		for (const change of changes) logger.info(`Stripe catalog: ${change}`)
		await applyCatalog(catalog, gateway, state, steps)
	} catch (error) {
		logger.warn({ err: error }, 'The Stripe catalog could not be compared.')
	}
}

/** Refuses a write to a billing model, and logs it (D-373 point 4). */
function refuse(caller: Caller, name: string, operation: string): never {
	const details = { model: name, operation }
	const callerId = caller.kind === 'user' ? caller.user.id : null
	const message = `${name} ${operation} refused.`
	runningOf(entry).logger.warn({ ...details, callerId }, message)
	throw new PublicError('ACCESS_DENIED', message, { details })
}

type Facts = { readonly caller: Caller; readonly name: string }

/**
 * A billing row goes with its payer, whoever deletes the payer (D-373 point
 * 3), and alone only by Master; then its customer is closed. The hook runs
 * in the delete's transaction after its one write: a payer still stored
 * means the row went alone, and the refusal rolls the delete back.
 */
async function deleted(facts: Facts & { readonly record: object }) {
	const { caller, name, record } = facts
	const running = runningOf(entry)
	const { subscription, purchase, balance, history } = running
	const billing = [subscription, purchase, balance, history]
	const model = billing.find((one) => one?.name === name)
	// The row holds its payer as `{ id }`.
	const ref: unknown =
		Reflect.get(record, 'payer') ?? Reflect.get(record, 'owner')
	const payer: unknown = Reflect.get(Object(ref), 'id')
	if (model === undefined || typeof payer !== 'string') return
	if (!isMaster(caller)) {
		const where = { id: payer }
		const kept = await model.payer.queries.findUnique({ where }, M)
		if (kept !== null) refuse(caller, name, 'delete')
	}
	if (running.stripe === undefined) return
	await closeJob.enqueue({ model: model.payer.name, payer })
}

/** Lets the ledger go when the application stops. */
let release: (() => void) | undefined

const definition = definePlugin<Stripe>({
	name: 'stripe',
	manifest,
	requires: { http: httpPlugin, jobs: jobsPlugin },
	models: [StripeCustomer, StripeEvent, StripeScan],
	api: ({ plugins, options }) => {
		const { webhookPath = '/webhooks/stripe' } = options
		if (typeof webhookPath !== 'string' || !webhookPath.startsWith('/')) {
			throw new Refused(`${entry}: webhookPath is a path, as /webhooks/stripe.`)
		}
		plugins.http.mount(webhookRoutes(webhookPath))
		plugins.jobs.add(stripeJobs)
	},
	functions: ({ options, models }) => catalogFunctions(options.catalog, models),
	// A billing model's writes are the plugin's, closed to others by its rules
	// (D-425); without an update hook its updates load no row (D-424).
	hooks: () =>
		buildingKind() === undefined
			? { afterUpdate: profileChanged }
			: { afterDelete: deleted },
	start: async ({ options, models, logger }) => {
		ownKeys(entry, options, optionKeys)
		const keys = keysOf(options.keys)
		const catalog: Catalog = catalogOf(entry, options)
		const { customer, oneSubscription = false } = options
		if (customer !== undefined && typeof customer !== 'function') {
			throw new Refused(`${entry}: customer is (payer) => its profile.`)
		}
		if (typeof oneSubscription !== 'boolean') {
			throw new Refused(`${entry}: oneSubscription is true or false.`)
		}
		const billing = {
			subscription: billingOf(models, 'subscription'),
			purchase: billingOf(models, 'purchase'),
			balance: billingOf(models, 'balance'),
			history: billingOf(models, 'history'),
		}
		const risk = riskOptionsOf(entry, options.risk)
		checkModels(catalog.products, billing)
		checkEnums(catalog.products, billing.subscription, billing.purchase)
		const running: Running = {
			stripe:
				keys === undefined
					? undefined
					: {
							gateway: gatewayOf(keys.secret),
							client: stripeClient(keys.secret),
							webhook: keys.webhook,
							live: isLive(keys.secret),
						},
			catalog,
			products: new Map(catalog.products.map((one) => [one.key, one])),
			customer,
			oneSubscription,
			risk,
			...billing,
			logger,
			portal: undefined,
		}
		useRunning(running)
		const { balance, history } = billing
		if (balance && history) release = holdLedger({ balance, history })
		await compare(running, logger)
	},
	stop: () => {
		release?.()
		release = undefined
		useRunning(undefined)
	},
})

/** Payments on Stripe's hosted pages; it requires `httpPlugin` and `jobsPlugin`. */
export const stripePlugin: PluginOf<Stripe> = definition.plugin
/** The plugin's entry in a billing model's `use`, which `define*` adds. */
export const stripeUse: UseOf<Stripe> = definition.use
/**
 * The payer model's entry in its `use`: a change of the profile `customer`
 * gives reaches Stripe (D-385).
 */
export const stripePayer: UseOf<Stripe> = definition.use
