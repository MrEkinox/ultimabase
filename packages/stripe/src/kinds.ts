// The models `defineSubscription`, `definePurchase`, `defineBalance` and
// `defineCreditHistory` returned, which the plugin finds among the application's at start.
import type { Enum } from 'ultimabase'

/** The billing model kinds (D-373). */
export type Kind = 'subscription' | 'purchase' | 'balance' | 'history'

/** What a billing model was declared with. */
export interface Declared {
	readonly kind: Kind
	/** Its payer's or owner's model: `() => User`. */
	readonly payer: () => object
	/** Its `product` and `price` enums, if typed (D-387). */
	readonly enums: Enums
	/** Whether its own fields hold a `currency`, once they are read (D-471). */
	readonly ownCurrency: () => boolean
}

/** A billing model's enums: what its `product` and `price` take. */
export interface Enums {
	readonly product?: Enum
	readonly price?: Enum
}

/** Each billing model, by its queries. */
export const billingModels: WeakMap<object, Declared> = new WeakMap()

let building: Kind | undefined

/** The kind of the billing model being defined, while `defineModel` reads its `use`. */
export function buildingKind(): Kind | undefined {
	return building
}

/** Defines a billing model of `kind`: its hooks are a billing model's (D-424). */
export function build<T>(kind: Kind, define: () => T): T {
	building = kind
	try {
		return define()
	} finally {
		building = undefined
	}
}
