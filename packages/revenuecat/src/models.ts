// The plugin's own models (D-110, D-457 point 5), which no application
// exposes: a payer's RevenueCat customer, and the events received.
import type { Field, ModelOf, ScalarOptions } from 'ultimabase'
import { defineModel, master } from 'ultimabase'

export const M: { readonly as: typeof master } = { as: master }

type Text = Field<string, ScalarOptions<string>>
type Optional<V> = Field<V | null, { readonly optional: true }>
type Counter = Field<
	number,
	{ readonly integer: true; readonly default: number }
>

type CustomerFields = {
	/** The payer's id, its App User ID (D-459 point 5). */
	readonly payer: Field<string, { readonly unique: true }>
	/** When the last sync written began to read RevenueCat. */
	readonly syncedAt: Optional<Date>
	/** The syncs begun, and the number of the last one written (D-375). */
	readonly syncsBegun: Counter
	readonly syncWritten: Counter
	/** When a subscription's period ends: the hourly job syncs it (D-460). */
	readonly renewsAt: Optional<Date>
	/** The newest event read in each environment (D-465 point 4). */
	readonly productionEvent: Optional<string>
	readonly sandboxEvent: Optional<string>
}

type CustomerIndexes = readonly [{ readonly fields: readonly ['renewsAt'] }]

/** One per payer (D-465 point 3). */
export const RevenueCatCustomer: ModelOf<
	'RevenueCatCustomer',
	CustomerFields,
	[],
	CustomerIndexes
> = defineModel({
	name: 'RevenueCatCustomer',
	fields: (f) => ({
		payer: f.string({ unique: true }),
		syncedAt: f.dateTime({ optional: true }),
		syncsBegun: f.number({ integer: true, default: 0 }),
		syncWritten: f.number({ integer: true, default: 0 }),
		renewsAt: f.dateTime({ optional: true }),
		productionEvent: f.string({ optional: true }),
		sandboxEvent: f.string({ optional: true }),
	}),
	indexes: [{ fields: ['renewsAt'] }],
})

type EventFields = {
	readonly revenueCatId: Field<string, { readonly unique: true }>
	/** `RENEWAL`: its webhook type. */
	readonly type: Text
	/** The App User IDs it names, as a JSON array (D-465 point 7). */
	readonly customers: Text
	readonly processedAt: Optional<Date>
}

/** Each event received, once (D-457 point 4). */
export const RevenueCatEvent: ModelOf<'RevenueCatEvent', EventFields, []> =
	defineModel({
		name: 'RevenueCatEvent',
		fields: (f) => ({
			revenueCatId: f.string({ unique: true }),
			type: f.string(),
			customers: f.string(),
			processedAt: f.dateTime({ optional: true }),
		}),
		indexes: [{ fields: ['processedAt'] }],
	})
