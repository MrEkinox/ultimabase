// `revenueCatPlugin(options)` (D-457): the webhook, the jobs, the billing
// models' hooks, and at start the checks of the catalog and the models.
// Nothing is read from RevenueCat at start (D-458 point 5).
import type { Http } from '@ultimabase/http'
import { httpPlugin } from '@ultimabase/http'
import type { Jobs } from '@ultimabase/jobs'
import { jobsPlugin } from '@ultimabase/jobs'
import type {
	Caller,
	ExposedModel,
	PluginOf,
	PluginTypes,
	UseOf,
} from 'ultimabase'
import { definePlugin, isMaster, PublicError, Refused } from 'ultimabase'
import { findLedger, holdLedger } from '@ultimabase/credits/internal'
import manifest from '../package.json' with { type: 'json' }
import { catalogFunctions } from './catalog-query.ts'
import { revenueCat } from './client.ts'
import { checkEnums } from './enums.ts'
import { closeJob, revenueCatJobs } from './jobs.ts'
import { checkSecret, ownKeys } from './keys.ts'
import type { Kind } from './kinds.ts'
import { billingModels, buildingKind } from './kinds.ts'
import { M, RevenueCatCustomer, RevenueCatEvent } from './models.ts'
import type { Product } from './product.ts'
import { placeIds } from './product.ts'
import type { Billing, Running } from './running.ts'
import { rowsOf, runningOf, useRunning } from './running.ts'
import { webhookRoutes } from './webhook.ts'

/** What `revenueCatPlugin` takes (D-457 point 2). */
export interface RevenueCatOptions {
	/** The RevenueCat project's id, `proj…`. */
	readonly projectId: string
	/** `undefined`: the application starts, and payments are unavailable. */
	readonly keys:
		{ readonly secret: string; readonly webhook: string } | undefined
	readonly products: readonly Product[]
	/** `/webhooks/revenuecat` by default. */
	readonly webhookPath?: string
	/** `true` adds the public query `revenueCatCatalog` (D-458 point 8). */
	readonly catalog?: boolean
}

/** The RevenueCat plugin's types (D-57). */
export interface RevenueCat extends PluginTypes {
	readonly name: 'revenuecat'
	readonly appOptions: RevenueCatOptions
	readonly requires: Http | Jobs
	readonly errors:
		| 'PAYMENT_UNAVAILABLE'
		| 'NOT_SUBSCRIBED'
		| 'NOT_CANCELABLE'
		| 'NOT_ENOUGH_CREDITS'
}

const entry = 'revenueCatPlugin'
const optionKeys = ['projectId', 'keys', 'products', 'webhookPath', 'catalog']
const names = {
	subscription: 'defineSubscription',
	purchase: 'definePurchase',
	balance: 'defineBalance',
	history: 'defineCreditHistory',
}

/** The keys, refused when one of them is unset. */
function keysOf(keys: unknown): RevenueCatOptions['keys'] {
	if (keys === undefined) return undefined
	ownKeys(`${entry}'s keys`, keys, ['secret', 'webhook'])
	const secret: unknown = Reflect.get(keys, 'secret')
	const webhook: unknown = Reflect.get(keys, 'webhook')
	checkSecret(`${entry}: keys.secret`, secret)
	if (typeof webhook !== 'string' || webhook.length < 16) {
		throw new Refused(
			`${entry}: keys.webhook is the webhook's signing secret, from RevenueCat's dashboard.`,
		)
	}
	return { secret, webhook }
}

/** The project's id, refused when it is not one. */
function projectOf(projectId: unknown): string {
	if (typeof projectId === 'string' && /^proj[\w-]+$/u.test(projectId)) {
		return projectId
	}
	throw new Refused(`${entry}: projectId is the project's id, proj….`)
}

const billingFrom = (
	model: ExposedModel,
	payer: ExposedModel,
	enums: Billing['enums'],
): Billing => ({
	name: model.schema.name,
	queries: rowsOf(model.queries),
	payer: { name: payer.schema.name, queries: rowsOf(payer.queries) },
	enums,
})

/** The one model of `kind` among the application's, with its payer's. */
function billingOf(
	models: readonly ExposedModel[],
	kind: Kind,
): Billing | undefined {
	if (kind === 'balance' || kind === 'history') {
		// Any package's `defineBalance` returned it (D-462, D-464).
		const found = findLedger(models, kind)
		return found === undefined
			? undefined
			: billingFrom(found.model, found.owner, {})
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
			`${schema.name}: only the RevenueCat plugin creates and updates it, so its access has no create, update or write rule, as { read: … }.`,
		)
	}
	const target = first.declared.payer()
	const payer = models.find(({ queries }) => queries === target)
	// The kernel refuses a relation to a model the application lacks.
	if (payer === undefined) {
		throw new TypeError(`${schema.name}'s payer is unknown.`)
	}
	return billingFrom(first.model, payer, first.declared.enums)
}

type Models = Pick<Running, 'subscription' | 'purchase' | 'balance' | 'history'>

/** Whether a product gives credits, by its price or with each of its prices. */
const givesCredits = (product: Product): boolean =>
	'prices' in product
		? Object.values(product.prices).some(({ gives = [] }) => gives.length > 0)
		: product.gives.length > 0

/**
 * Refuses two payer models (D-465 point 3), a product no model records, and
 * credits without their history.
 */
function checkModels(
	products: readonly Product[],
	models: Models,
): Billing['payer'] | undefined {
	const { subscription, purchase, balance, history } = models
	const declared = [subscription, purchase, balance, history].filter(
		(one) => one !== undefined,
	)
	const [first] = declared
	for (const other of declared) {
		if (first && other.payer.name !== first.payer.name) {
			throw new Refused(
				`${first.name} and ${other.name} name one payer model: ${first.payer.name} or ${other.payer.name}.`,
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
	return first?.payer
}

/** Refuses a write to a billing model, and logs it (D-425). */
function refuse(caller: Caller, name: string, operation: string): never {
	const details = { model: name, operation }
	const callerId = caller.kind === 'user' ? caller.user.id : null
	const message = `${name} ${operation} refused.`
	runningOf(entry).logger.warn({ ...details, callerId }, message)
	throw new PublicError('ACCESS_DENIED', message, { details })
}

type Facts = { readonly caller: Caller; readonly name: string }

/**
 * A billing or ledger row goes with its payer, whoever deletes the payer,
 * and alone only by Master; then its customer is closed (D-461 point 7). A
 * history row a caller deletes would let its payment give again. The hook
 * runs in the delete's transaction after its one write: a payer still
 * stored means the row went alone, and the refusal rolls the delete back.
 */
async function deleted(facts: Facts & { readonly record: object }) {
	const { caller, name, record } = facts
	const running = runningOf(entry)
	const { subscription, purchase, balance, history } = running
	const billing = [subscription, purchase, balance, history]
	const model = billing.find((one) => one?.name === name)
	// The row holds its payer, or its owner, as `{ id }`.
	const ref: unknown =
		Reflect.get(record, 'payer') ?? Reflect.get(record, 'owner')
	const payer: unknown = Reflect.get(Object(ref), 'id')
	if (model === undefined || typeof payer !== 'string') return
	if (!isMaster(caller)) {
		const where = { id: payer }
		const kept = await model.payer.queries.findUnique({ where }, M)
		if (kept !== null) refuse(caller, name, 'delete')
	}
	if (running.revenueCat === undefined) return
	await closeJob.enqueue({ payer })
}

/** Lets the ledger go when the application stops. */
let release: (() => void) | undefined

const definition = definePlugin<RevenueCat>({
	name: 'revenuecat',
	manifest,
	requires: { http: httpPlugin, jobs: jobsPlugin },
	models: [RevenueCatCustomer, RevenueCatEvent],
	api: ({ plugins, options }) => {
		const { webhookPath = '/webhooks/revenuecat' } = options
		if (typeof webhookPath !== 'string' || !webhookPath.startsWith('/')) {
			throw new Refused(
				`${entry}: webhookPath is a path, as /webhooks/revenuecat.`,
			)
		}
		plugins.http.mount(webhookRoutes(webhookPath))
		plugins.jobs.add(revenueCatJobs)
	},
	functions: ({ options, models }) => catalogFunctions(options.catalog, models),
	// A billing model's writes are the plugin's, closed to others by its rules
	// (D-425); without an update hook its updates load no row (D-424).
	hooks: () => (buildingKind() === undefined ? {} : { afterDelete: deleted }),
	start: ({ options, models, logger }) => {
		ownKeys(entry, options, optionKeys)
		const projectId = projectOf(options.projectId)
		const keys = keysOf(options.keys)
		if (!Array.isArray(options.products)) {
			throw new Refused(`${entry}: products lists defineProduct's products.`)
		}
		const products: readonly Product[] = options.products
		const placed = placeIds(products)
		const billing = {
			subscription: billingOf(models, 'subscription'),
			purchase: billingOf(models, 'purchase'),
			balance: billingOf(models, 'balance'),
			history: billingOf(models, 'history'),
		}
		const payer = checkModels(products, billing)
		checkEnums(products, billing.subscription, billing.purchase)
		useRunning({
			revenueCat:
				keys === undefined
					? undefined
					: {
							client: revenueCat(projectId, keys.secret),
							webhook: keys.webhook,
						},
			products,
			placed,
			...billing,
			payer,
			logger,
			storeIds: new Map(),
			entitlementIds: new Map(),
		})
		const { balance, history } = billing
		if (balance && history) release = holdLedger({ balance, history })
	},
	stop: () => {
		release?.()
		release = undefined
		useRunning(undefined)
	},
})

/** Store purchases tracked through RevenueCat; it requires `httpPlugin` and `jobsPlugin`. */
export const revenueCatPlugin: PluginOf<RevenueCat> = definition.plugin
/** The plugin's entry in a billing model's `use`, which `define*` adds. */
export const revenueCatUse: UseOf<RevenueCat> = definition.use
