// The models `defineSubscription` and `definePurchase` returned, which the
// plugin finds among the application's at start.
import type { Enum } from 'ultimabase'

/** The billing model kinds (D-459), and the ledger's (D-462). */
export type Kind = 'subscription' | 'purchase' | 'balance' | 'history'

/** What a billing model was declared with. */
export interface Declared {
	readonly kind: Kind
	/** Its payer's model: `() => User`. */
	readonly payer: () => object
	/** Its `product`, `price` and `entitlements` enums, if typed. */
	readonly enums: Enums
}

/** A billing model's enums: what its `product`, `price` and entitlements take. */
export interface Enums {
	readonly product?: Enum
	readonly price?: Enum
	readonly entitlement?: Enum
}

/** Each billing model, by its queries. */
export const billingModels: WeakMap<object, Declared> = new WeakMap()

let building: Kind | undefined

/** The kind of the billing model being defined, while `defineModel` reads its `use`. */
export function buildingKind(): Kind | undefined {
	return building
}

/** Defines a model of `kind`: its hooks are a billing model's (D-424). */
export function build<T>(kind: Kind, define: () => T): T {
	building = kind
	try {
		return define()
	} finally {
		building = undefined
	}
}
