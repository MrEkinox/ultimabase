// The application's enums of a billing model's product and price (D-387,
// D-459): refused at start when they miss a key of the catalog. The
// entitlements' enum is checked by the sync, since they live in RevenueCat.
import { Refused } from 'ultimabase'
import type { Enums } from './kinds.ts'
import type { Product } from './product.ts'
import type { Billing } from './running.ts'

/** Refuses a key of the catalog that the model's enum `option` misses. */
function refuseMissing(
	entry: string,
	model: Billing | undefined,
	option: keyof Enums,
	keys: readonly string[],
	what: string,
): void {
	const values = model?.enums[option]?.values
	if (model === undefined || values === undefined) return
	const key = keys.find((one) => !values.includes(one))
	if (key === undefined) return
	throw new Refused(
		`${entry}(${model.name}): ${option} misses '${key}', ${what} of the catalog.`,
	)
}

/** Refuses enums that miss a product key or a price name of the catalog. */
export function checkEnums(
	products: readonly Product[],
	subscription: Billing | undefined,
	purchase: Billing | undefined,
): void {
	const recurring = products.flatMap((one) => ('prices' in one ? [one] : []))
	const keys = recurring.map(({ key }) => key)
	const prices = recurring.flatMap(({ prices: each }) => Object.keys(each))
	const once = products.flatMap((one) => ('prices' in one ? [] : [one.key]))
	const subscribe = 'defineSubscription'
	refuseMissing(subscribe, subscription, 'product', keys, 'a key')
	refuseMissing(subscribe, subscription, 'price', prices, 'a price name')
	refuseMissing('definePurchase', purchase, 'product', once, 'a key')
}
