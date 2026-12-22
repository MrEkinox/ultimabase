// `defineSubscription`, `definePurchase`, `defineBalance` and
// `defineCreditHistory` (D-373, D-377): the application's own models of what
// a payer bought and of its credits, which only the plugins write. Each is
// an ordinary model with the plugin first in its `use`; the ledger's are
// built by `@ultimabase/credits` (D-462).
import type {
	Enum,
	FieldShapes,
	IndexShape,
	ModelFields,
	ModelIndexes,
	ModelOf,
	ModelUse,
	PluginTypes,
} from 'ultimabase'
import { defineModel, Refused } from 'ultimabase'
import { knownKeys } from 'ultimabase/internal'
import type { FieldBuilders } from 'ultimabase'
import { billingModels, build, type Kind } from './kinds.ts'
import type { Stripe } from './plugin.ts'
import { stripeUse } from './plugin.ts'
import type {
	DefineBalance,
	DefineCreditHistory,
	LedgerDefiners,
} from '@ultimabase/credits/internal'
import { ledgerDefiners } from '@ultimabase/credits/internal'
import type { PurchaseFields, SubscriptionFields } from './billing-fields.ts'
import { intervals, statuses } from './billing-fields.ts'

type Uses = readonly ModelUse<string, PluginTypes>[]
/** A billing model's `use`: the plugin first, then the developer's. */
export type WithStripe<U extends Uses> = readonly [
	ModelUse<'stripe', Stripe>,
	...U,
]

type Definition<N, F, U extends Uses, X, A> = {
	readonly name: N
	/** The stored table's or collection's name (D-63). */
	readonly dbName?: string
	readonly use?: U
	readonly indexes?: ModelIndexes<X, F & A, WithStripe<U>>
}
type Own<F, U extends Uses> = { readonly fields: ModelFields<F, WithStripe<U>> }
/** The enums that type a subscription's product and price (D-387). */
type Typed<K extends string, R extends string> = {
	readonly product?: Enum<K>
	readonly price?: Enum<R>
}
/** The enum that types a purchase's product (D-387). */
type TypedOnce<K extends string> = { readonly product?: Enum<K> }
type Enums = { product?: Enum; price?: Enum }
/** The models of what a payer bought; the ledger's are `@ultimabase/credits`'s. */
type Bought = Exclude<Kind, 'balance' | 'history'>

const added = (
	f: FieldBuilders<never>,
	kind: Bought,
	payer: () => object,
	typed: Enums,
): object => {
	const ref = f.one(payer, { onDelete: 'cascade' })
	const optional = { optional: true } as const
	// A key the enum, if any, takes (D-387).
	const keyed = (values: Enum | undefined, option?: typeof optional) =>
		values === undefined ? f.string(option) : f.enumOf(values, option)
	if (kind === 'subscription') {
		return {
			payer: ref,
			stripeId: f.string({ unique: true }),
			product: keyed(typed.product),
			price: keyed(typed.price),
			status: f.enumOf(statuses),
			quantity: f.number({ integer: true }),
			amount: f.number({ integer: true }),
			currency: f.string(optional),
			every: f.enumOf(intervals),
			everyCount: f.number({ integer: true }),
			currentPeriodEnd: f.dateTime(),
			cancelAt: f.dateTime(optional),
			canceledAt: f.dateTime(optional),
			trialEnd: f.dateTime(optional),
			startedAt: f.dateTime(),
			scheduledProduct: keyed(typed.product, optional),
			scheduledPrice: keyed(typed.price, optional),
			scheduledAt: f.dateTime(optional),
		}
	}
	return {
		payer: ref,
		stripeId: f.string({ unique: true }),
		product: keyed(typed.product),
		quantity: f.number({ integer: true }),
		amount: f.number({ integer: true }),
		currency: f.string(optional),
		refunded: f.number({ integer: true }),
		status: f.enumOf(['paid', 'refunded']),
		paidAt: f.dateTime(),
		receiptUrl: f.string(optional),
	}
}

// The kernel checks the model the thunk returns.
const isThunk = (value: unknown): value is () => object =>
	typeof value === 'function'

const entries = {
	subscription: ['defineSubscription', 'payer', ['product', 'price']],
	purchase: ['definePurchase', 'payer', ['product']],
} as const

const isEnum = (value: unknown): value is Enum =>
	typeof value === 'object' &&
	value !== null &&
	Array.isArray(Reflect.get(value, 'values'))

type Loose = {
	readonly name: string
	readonly dbName?: string
	readonly use?: Uses
	readonly fields?: Function
	readonly indexes?: readonly IndexShape[]
}

/** Builds a billing model of `kind` from the developer's definition. */
function billingModel(kind: Bought, definition: Loose): object {
	const [entry, key, options] = entries[kind]
	const { name, fields } = definition
	const keys = ['name', 'dbName', key, 'use', 'fields', 'indexes', ...options]
	knownKeys(name, definition, keys, 'access, hooks and plugin options')
	const payer: unknown = Reflect.get(definition, key)
	if (!isThunk(payer)) {
		throw new Refused(`${entry}(${name}): ${key} is () => its model.`)
	}
	const target = payer
	const typed: Enums = {}
	for (const option of options) {
		const value: unknown = Reflect.get(definition, option)
		if (value === undefined) continue
		if (!isEnum(value)) {
			throw new Refused(`${entry}(${name}): ${option} is a defineEnum.`)
		}
		typed[option] = value
	}
	let ownCurrency = false
	const model: object = build(kind, () =>
		defineModel<string, FieldShapes, Uses, readonly IndexShape[]>({
			name,
			...(definition.dbName === undefined ? {} : { dbName: definition.dbName }),
			use: [stripeUse(), ...(definition.use ?? [])],
			fields: (f) => {
				const own: unknown =
					fields === undefined ? {} : Reflect.apply(fields, undefined, [f])
				if (typeof own !== 'object' || own === null) {
					throw new Refused(`${entry}(${name}): fields returns an object.`)
				}
				const adds = added(f, kind, target, typed)
				// Added in 1.4: an application's own field stays its own (D-471).
				ownCurrency = Object.hasOwn(own, 'currency')
				const taken = Object.keys(adds).find(
					(field) => field !== 'currency' && Object.hasOwn(own, field),
				)
				if (taken !== undefined) {
					throw new Refused(
						`${entry}(${name}): ${taken} is a field ${entry} adds.`,
					)
				}
				return ownCurrency ? { ...adds, ...own } : { ...own, ...adds }
			},
			indexes: definition.indexes ?? [],
		}),
	)
	billingModels.set(model, {
		kind,
		payer: target,
		enums: typed,
		ownCurrency: () => ownCurrency,
	})
	return model
}

/** The application's subscriptions, with its own fields (D-373). */
export function defineSubscription<
	const N extends string,
	const P extends () => object,
	const F extends FieldShapes,
	const U extends Uses = [],
	const X extends readonly IndexShape[] = [],
	const K extends string = string,
	const R extends string = string,
>(
	definition: Definition<N, F, U, X, SubscriptionFields<P, K, R>> &
		Own<F, U> & { readonly payer: P } & Typed<K, R>,
): ModelOf<N, F & SubscriptionFields<P, K, R>, WithStripe<U>, X>
/** The application's subscriptions (D-373). */
export function defineSubscription<
	const N extends string,
	const P extends () => object,
	const U extends Uses = [],
	const X extends readonly IndexShape[] = [],
	const K extends string = string,
	const R extends string = string,
>(
	definition: Definition<N, {}, U, X, SubscriptionFields<P, K, R>> & {
		readonly payer: P
	} & Typed<K, R>,
): ModelOf<N, SubscriptionFields<P, K, R>, WithStripe<U>, X>
export function defineSubscription(definition: Loose): object {
	return billingModel('subscription', definition)
}

/** The application's one-time purchases, with its own fields (D-373). */
export function definePurchase<
	const N extends string,
	const P extends () => object,
	const F extends FieldShapes,
	const U extends Uses = [],
	const X extends readonly IndexShape[] = [],
	const K extends string = string,
>(
	definition: Definition<N, F, U, X, PurchaseFields<P, K>> &
		Own<F, U> & { readonly payer: P } & TypedOnce<K>,
): ModelOf<N, F & PurchaseFields<P, K>, WithStripe<U>, X>
/** The application's one-time purchases (D-373). */
export function definePurchase<
	const N extends string,
	const P extends () => object,
	const U extends Uses = [],
	const X extends readonly IndexShape[] = [],
	const K extends string = string,
>(
	definition: Definition<N, {}, U, X, PurchaseFields<P, K>> & {
		readonly payer: P
	} & TypedOnce<K>,
): ModelOf<N, PurchaseFields<P, K>, WithStripe<U>, X>
export function definePurchase(definition: Loose): object {
	return billingModel('purchase', definition)
}

const ledger: LedgerDefiners<ModelUse<'stripe', Stripe>> = ledgerDefiners(
	() => stripeUse(),
	// A ledger model's hooks are a billing model's (D-424, D-425).
	(kind, define) => build(kind, define),
)

/** The application's credit balances (D-374, D-462). */
export const defineBalance: DefineBalance<ModelUse<'stripe', Stripe>> =
	ledger.defineBalance
/** The application's history of credits: each move, given or spent (D-377). */
export const defineCreditHistory: DefineCreditHistory<
	ModelUse<'stripe', Stripe>
> = ledger.defineCreditHistory
