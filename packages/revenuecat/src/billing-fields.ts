// The fields each billing model adds to the application's own (D-459),
// typed by the product, price and entitlement enums it was given.
import type { Field, One, ScalarOptions } from 'ultimabase'
import type { Environment, Status } from './api.ts'

type Int = Field<number, { readonly integer: true }>
type Moment = Field<Date, ScalarOptions<Date>>
type Text = Field<string, ScalarOptions<string>>
type Optional<V> = Field<V | null, { readonly optional: true }>
type RevenueCatId = Field<string, { readonly unique: true }>
type PayerOf<P> = One<P, { readonly onDelete: 'cascade' }>
type OneOf<V extends string> = Field<V, ScalarOptions<string>>

export type { Environment, Status } from './api.ts'

/**
 * The fields `defineSubscription` adds; `P` is the payer's thunk, `K`, `R`
 * and `E` the values of its `product`, `price` and `entitlements` enums.
 */
export type SubscriptionFields<
	P,
	K extends string = string,
	R extends string = string,
	E extends string = string,
> = {
	readonly payer: PayerOf<P>
	readonly revenueCatId: RevenueCatId
	/** The catalog's keys, null for a store id it does not name (D-458). */
	readonly product: Optional<K>
	readonly price: Optional<R>
	/**
	 * The product's id in its store, `adventurer_month`; null for an
	 * entitlement `revenueCat.grantEntitlement` gave (D-465 point 9).
	 */
	readonly storeProduct: Optional<string>
	/** RevenueCat's name of the store: `app_store`, `promotional`. */
	readonly store: Text
	readonly environment: OneOf<Environment>
	readonly status: OneOf<Status>
	/** Whether it gives its entitlements now. */
	readonly givesAccess: Field<boolean, ScalarOptions<boolean>>
	/** The entitlements it gives, by their identifiers. */
	readonly entitlements: Field<readonly E[], { readonly list: true }>
	readonly willRenew: Field<boolean, ScalarOptions<boolean>>
	readonly startedAt: Moment
	readonly currentPeriodEnd: Optional<Date>
	/** When it ends, once it will not renew. */
	readonly cancelAt: Optional<Date>
	/** A change that waits for the period's end. */
	readonly scheduledProduct: Optional<K>
	readonly scheduledPrice: Optional<R>
	/**
	 * What the last period cost, in the currency's smallest unit, and its
	 * currency, `'EUR'`; null until its payment's event is read (D-465).
	 */
	readonly amount: Optional<number>
	readonly currency: Optional<string>
}

/** The fields `definePurchase` adds; `K`, its `product` enum's values. */
export type PurchaseFields<P, K extends string = string> = {
	readonly payer: PayerOf<P>
	readonly revenueCatId: RevenueCatId
	readonly product: Optional<K>
	readonly storeProduct: Text
	readonly store: Text
	readonly environment: OneOf<Environment>
	readonly quantity: Int
	/** In the currency's smallest unit; null until its event is read. */
	readonly amount: Optional<number>
	readonly refunded: Optional<number>
	readonly currency: Optional<string>
	readonly status: OneOf<'paid' | 'refunded'>
	readonly paidAt: Moment
}

export type { BalanceFields, CreditHistoryFields } from '@ultimabase/credits'
