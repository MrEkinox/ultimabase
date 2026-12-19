// `defineSubscription`, `definePurchase`, `defineBalance` and
// `defineCreditHistory` (D-459, D-464): the application's own models of what
// a payer bought through RevenueCat and of its credits, which only the
// plugins write. Each is an ordinary model with the plugin first in its
// `use`; the ledger's are built by `@ultimabase/credits` (D-462).
import type {
	Enum,
	FieldBuilders,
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
import type {
	DefineBalance,
	DefineCreditHistory,
	LedgerDefiners,
} from '@ultimabase/credits/internal'
import { ledgerDefiners } from '@ultimabase/credits/internal'
import { environments, statuses } from './api.ts'
import type { PurchaseFields, SubscriptionFields } from './billing-fields.ts'
import type { Enums, Kind } from './kinds.ts'
import { billingModels, build } from './kinds.ts'
import type { RevenueCat } from './plugin.ts'
import { revenueCatUse } from './plugin.ts'

type Uses = readonly ModelUse<string, PluginTypes>[]
/** A billing model's `use`: the plugin first, then the developer's. */
export type WithRevenueCat<U extends Uses> = readonly [
	ModelUse<'revenuecat', RevenueCat>,
	...U,
]

type Definition<N, F, U extends Uses, X, A> = {
	readonly name: N
	/** The stored table's or collection's name (D-63). */
	readonly dbName?: string
	readonly use?: U
	readonly indexes?: ModelIndexes<X, F & A, WithRevenueCat<U>>
}
type Own<F, U extends Uses> = {
	readonly fields: ModelFields<F, WithRevenueCat<U>>
}
/** The enums that type a subscription's product, price and entitlements. */
type Typed<K extends string, R extends string, E extends string> = {
	readonly product?: Enum<K>
	readonly price?: Enum<R>
	readonly entitlements?: Enum<E>
}
/** The enum that types a purchase's product. */
type TypedOnce<K extends string> = { readonly product?: Enum<K> }
type Bought = Exclude<Kind, 'balance' | 'history'>
type Mutable = { -readonly [K in keyof Enums]: Enums[K] }

const added = (
	f: FieldBuilders<never>,
	kind: Bought,
	payer: () => object,
	typed: Enums,
): object => {
	const optional = { optional: true } as const
	// A key the enum, if any, takes.
	const keyed = (values: Enum | undefined) =>
		values === undefined ? f.string(optional) : f.enumOf(values, optional)
	const shared = {
		payer: f.one(payer, { onDelete: 'cascade' }),
		revenueCatId: f.string({ unique: true }),
		product: keyed(typed.product),
		store: f.string(),
		environment: f.enumOf(environments),
	}
	const paid = {
		amount: f.number({ integer: true, optional: true }),
		currency: f.string(optional),
	}
	if (kind === 'purchase') {
		return {
			...shared,
			storeProduct: f.string(),
			quantity: f.number({ integer: true }),
			...paid,
			refunded: f.number({ integer: true, optional: true }),
			status: f.enumOf(['paid', 'refunded']),
			paidAt: f.dateTime(),
		}
	}
	const list = { list: true } as const
	return {
		...shared,
		// Null for a granted entitlement, which no store sells (D-465).
		storeProduct: f.string(optional),
		price: keyed(typed.price),
		status: f.enumOf(statuses),
		givesAccess: f.boolean(),
		entitlements:
			typed.entitlement === undefined
				? f.string(list)
				: f.enumOf(typed.entitlement, list),
		willRenew: f.boolean(),
		startedAt: f.dateTime(),
		currentPeriodEnd: f.dateTime(optional),
		cancelAt: f.dateTime(optional),
		scheduledProduct: keyed(typed.product),
		scheduledPrice: keyed(typed.price),
		...paid,
	}
}

// The kernel checks the model the thunk returns.
const isThunk = (value: unknown): value is () => object =>
	typeof value === 'function'

const entries = {
	subscription: [
		'defineSubscription',
		[
			['product', 'product'],
			['price', 'price'],
			['entitlements', 'entitlement'],
		],
	],
	purchase: ['definePurchase', [['product', 'product']]],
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
	const [entry, options] = entries[kind]
	const { name, fields } = definition
	const keys = [
		'name',
		'dbName',
		'payer',
		'use',
		'fields',
		'indexes',
		...options.map(([option]) => option),
	]
	knownKeys(name, definition, keys, 'access, hooks and plugin options')
	const payer: unknown = Reflect.get(definition, 'payer')
	if (!isThunk(payer)) {
		throw new Refused(`${entry}(${name}): payer is () => its model.`)
	}
	const target = payer
	const typed: Mutable = {}
	for (const [option, slot] of options) {
		const value: unknown = Reflect.get(definition, option)
		if (value === undefined) continue
		if (!isEnum(value)) {
			throw new Refused(`${entry}(${name}): ${option} is a defineEnum.`)
		}
		typed[slot] = value
	}
	const model: object = build(kind, () =>
		defineModel<string, FieldShapes, Uses, readonly IndexShape[]>({
			name,
			...(definition.dbName === undefined ? {} : { dbName: definition.dbName }),
			use: [revenueCatUse(), ...(definition.use ?? [])],
			fields: (f) => {
				const own: unknown =
					fields === undefined ? {} : Reflect.apply(fields, undefined, [f])
				if (typeof own !== 'object' || own === null) {
					throw new Refused(`${entry}(${name}): fields returns an object.`)
				}
				const adds = added(f, kind, target, typed)
				const taken = Object.keys(adds).find((field) =>
					Object.hasOwn(own, field),
				)
				if (taken !== undefined) {
					throw new Refused(
						`${entry}(${name}): ${taken} is a field ${entry} adds.`,
					)
				}
				return { ...own, ...adds }
			},
			indexes: definition.indexes ?? [],
		}),
	)
	billingModels.set(model, { kind, payer: target, enums: typed })
	return model
}

/** The application's store subscriptions, with its own fields (D-459). */
export function defineSubscription<
	const N extends string,
	const P extends () => object,
	const F extends FieldShapes,
	const U extends Uses = [],
	const X extends readonly IndexShape[] = [],
	const K extends string = string,
	const R extends string = string,
	const E extends string = string,
>(
	definition: Definition<N, F, U, X, SubscriptionFields<P, K, R, E>> &
		Own<F, U> & { readonly payer: P } & Typed<K, R, E>,
): ModelOf<N, F & SubscriptionFields<P, K, R, E>, WithRevenueCat<U>, X>
/** The application's store subscriptions (D-459). */
export function defineSubscription<
	const N extends string,
	const P extends () => object,
	const U extends Uses = [],
	const X extends readonly IndexShape[] = [],
	const K extends string = string,
	const R extends string = string,
	const E extends string = string,
>(
	definition: Definition<N, {}, U, X, SubscriptionFields<P, K, R, E>> & {
		readonly payer: P
	} & Typed<K, R, E>,
): ModelOf<N, SubscriptionFields<P, K, R, E>, WithRevenueCat<U>, X>
export function defineSubscription(definition: Loose): object {
	return billingModel('subscription', definition)
}

/** The application's one-time store purchases, with its own fields (D-459). */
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
): ModelOf<N, F & PurchaseFields<P, K>, WithRevenueCat<U>, X>
/** The application's one-time store purchases (D-459). */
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
): ModelOf<N, PurchaseFields<P, K>, WithRevenueCat<U>, X>
export function definePurchase(definition: Loose): object {
	return billingModel('purchase', definition)
}

type Entry = ModelUse<'revenuecat', RevenueCat>

const ledger: LedgerDefiners<Entry> = ledgerDefiners(
	() => revenueCatUse(),
	// A ledger model's hooks are a billing model's (D-424, D-425).
	(kind, define) => build(kind, define),
)

/** The application's credit balances (D-462, D-464). */
export const defineBalance: DefineBalance<Entry> = ledger.defineBalance
/** The application's history of credits: each move, given or spent. */
export const defineCreditHistory: DefineCreditHistory<Entry> =
	ledger.defineCreditHistory
