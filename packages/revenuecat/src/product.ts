// `defineProduct` (D-458): what an application sells, named by the ids of
// the products it created in the stores and in RevenueCat. A subscription
// has prices by name; a product paid once has its ids and the credits it
// gives. Several ids name one price: a new price is a new store product.
import { Refused } from 'ultimabase'
import type { CreditAmount } from '@ultimabase/credits'
import { checkKey, ownKeys, whereOf } from './keys.ts'

/** A subscription's price: the store product ids that bill it. */
export interface StorePrice {
	/** The products' identifiers in their stores, as `adventurer_month`. */
	readonly ids: readonly string[]
	/** The credits each paid period gives (D-462). */
	readonly gives?: readonly CreditAmount[]
}

/** A subscription, with its prices by name. */
export interface SubscriptionProduct<
	K extends string = string,
	P extends string = string,
> {
	/** The product's name in the application, never changed. */
	readonly key: K
	readonly prices: { readonly [N in P]: StorePrice }
}

/** A product paid once, and the credits it gives. */
export interface OneTimeProduct<K extends string = string> {
	readonly key: K
	readonly ids: readonly string[]
	readonly gives: readonly CreditAmount[]
}

/** A product of the catalog. */
export type Product = SubscriptionProduct | OneTimeProduct

/** Refuses a list of store ids: none, one that is not a string, or one twice. */
function checkIds(where: string, ids: unknown): readonly string[] {
	if (!Array.isArray(ids) || ids.length === 0) {
		throw new Refused(
			`${where}: ids lists the store product ids, as ['gems_500'].`,
		)
	}
	const seen = new Set<string>()
	for (const id of ids) {
		if (typeof id !== 'string' || id.trim() === '') {
			throw new Refused(
				`${where}: ids lists the store product ids, as ['gems_500'].`,
			)
		}
		if (seen.has(id)) throw new Refused(`${where}: ids names ${id} twice.`)
		seen.add(id)
	}
	return [...seen]
}

/** Refuses what a product gives: one credit twice, or a bad one. */
function checkGives(where: string, gives: unknown): readonly CreditAmount[] {
	if (!Array.isArray(gives)) {
		throw new Refused(`${where}: gives lists credits, as [gems(500)].`)
	}
	const given = new Set<unknown>()
	return gives.map((item: unknown) => {
		const credit: unknown =
			typeof item === 'object' && item !== null
				? Reflect.get(item, 'credit')
				: undefined
		const amount: unknown = Reflect.get(Object(item), 'amount')
		if (typeof credit !== 'string') {
			throw new Refused(`${where}: gives lists credits, as [gems(500)].`)
		}
		if (!Number.isSafeInteger(amount) || Number(amount) <= 0) {
			throw new Refused(
				`${where} gives ${credit}: ${String(amount)} is not a positive integer.`,
			)
		}
		if (given.has(credit)) throw new Refused(`${where}: gives ${credit} twice.`)
		given.add(credit)
		return { credit, amount: Number(amount) }
	})
}

/** Refuses a subscription's prices: none, or a bad one. */
function checkPrices(
	where: string,
	prices: unknown,
): Readonly<Record<string, StorePrice>> {
	if (typeof prices !== 'object' || prices === null) {
		throw new Refused(`${where}: prices holds the prices by name.`)
	}
	const names = Object.keys(prices)
	if (names.length === 0) {
		throw new Refused(`${where}: prices holds at least one price.`)
	}
	const checked: Record<string, StorePrice> = {}
	for (const name of names) {
		checkKey(where, name)
		const at = `${where}.${name}`
		const price: unknown = Reflect.get(prices, name)
		ownKeys(at, price, ['ids', 'gives'])
		const ids = checkIds(at, Reflect.get(price, 'ids'))
		const gives: unknown = Reflect.get(price, 'gives')
		checked[name] =
			gives === undefined ? { ids } : { ids, gives: checkGives(at, gives) }
	}
	return checked
}

/** A subscription and its prices (D-458). */
export function defineProduct<
	const K extends string,
	const P extends string,
>(definition: {
	readonly key: K
	readonly prices: { readonly [N in P]: StorePrice }
}): SubscriptionProduct<K, P>
/** A product paid once, and the credits it gives (D-458). */
export function defineProduct<const K extends string>(definition: {
	readonly key: K
	readonly ids: readonly string[]
	readonly gives?: readonly CreditAmount[]
}): OneTimeProduct<K>
export function defineProduct(definition: {
	readonly key: string
	readonly prices?: Readonly<Record<string, StorePrice>>
	readonly ids?: readonly string[]
	readonly gives?: readonly CreditAmount[]
}): Product {
	ownKeys('defineProduct', definition, ['key', 'prices', 'ids', 'gives'])
	checkKey('defineProduct', definition.key)
	const where = whereOf('defineProduct', definition)
	const { key, prices, ids } = definition
	if ((prices === undefined) === (ids === undefined)) {
		throw new Refused(
			`${where}: a product has either prices, for a subscription, or ids, paid once.`,
		)
	}
	if (ids === undefined) {
		if (definition.gives !== undefined) {
			throw new Refused(
				`${where}: a subscription's gives goes in each of its prices.`,
			)
		}
		return Object.freeze({ key, prices: checkPrices(where, prices) })
	}
	return Object.freeze({
		key,
		ids: checkIds(where, ids),
		gives: checkGives(where, definition.gives ?? []),
	})
}

/** A store product id's place in the catalog. */
export interface Placed {
	readonly product: Product
	/** The subscription's price name; `null` for a product paid once. */
	readonly price: string | null
	readonly gives: readonly CreditAmount[]
}

/**
 * Each store id of the catalog, with its product and price; refuses a key
 * twice, or one id in two products or prices (D-458 point 4).
 */
export function placeIds(
	products: readonly Product[],
): ReadonlyMap<string, Placed> {
	const keys = new Set<string>()
	const placed = new Map<string, Placed>()
	const place = (id: string, at: Placed, where: string) => {
		const other = placed.get(id)
		if (other !== undefined) {
			const was = [other.product.key, other.price].filter(Boolean).join('.')
			throw new Refused(
				`revenueCatPlugin: ${id} is in ${was} and in ${where}; a store id names one price.`,
			)
		}
		placed.set(id, at)
	}
	for (const product of products) {
		if (keys.has(product.key)) {
			throw new Refused(
				`revenueCatPlugin: two products have the key ${product.key}.`,
			)
		}
		keys.add(product.key)
		if ('ids' in product) {
			const at = { product, price: null, gives: product.gives }
			for (const id of product.ids) place(id, at, product.key)
			continue
		}
		for (const [name, price] of Object.entries(product.prices)) {
			const at = { product, price: name, gives: price.gives ?? [] }
			for (const id of price.ids) place(id, at, `${product.key}.${name}`)
		}
	}
	return placed
}
