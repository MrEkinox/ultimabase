// The catalog a client reads (D-458 point 8, D-465 point 2):
// `revenueCatCatalog`, the public query the `catalog` option adds, and
// `revenueCat.catalog()` on the server. It has no amount: the SDK shows the
// store's price for the payer's country.
import type { Enum, ExposedModel, FunctionShape } from 'ultimabase'
import { allow, defineFunction, Refused } from 'ultimabase'
import type { CreditAmount } from '@ultimabase/credits'
import type { Kind } from './kinds.ts'
import { billingModels } from './kinds.ts'
import { runningOf } from './running.ts'

/** A subscription's price: the store products that bill it. */
export interface CatalogPrice {
	readonly name: string
	readonly ids: readonly string[]
	readonly gives: readonly CreditAmount[]
}

/** The catalog, in its declared order. */
export interface CatalogView {
	readonly subscriptions: readonly {
		readonly key: string
		readonly prices: readonly CatalogPrice[]
	}[]
	readonly purchases: readonly {
		readonly key: string
		readonly ids: readonly string[]
		readonly gives: readonly CreditAmount[]
	}[]
}

const credits = (gives: readonly CreditAmount[] = []) =>
	gives.map(({ credit, amount }) => ({ credit, amount }))

/** The running catalog, as the query returns it. */
export function catalog(): CatalogView {
	const { products } = runningOf('revenueCat.catalog')
	return {
		subscriptions: products.flatMap((one) =>
			'prices' in one
				? [
						{
							key: one.key,
							prices: Object.entries(one.prices).map(([name, price]) => ({
								name,
								ids: [...price.ids],
								gives: credits(price.gives),
							})),
						},
					]
				: [],
		),
		purchases: products.flatMap((one) =>
			'prices' in one
				? []
				: [{ key: one.key, ids: [...one.ids], gives: credits(one.gives) }],
		),
	}
}

/** Standard Schema with its JSON Schema export (standardschema.dev). */
interface StandardSchema<T> {
	readonly '~standard': {
		readonly version: 1
		readonly vendor: string
		readonly validate: (value: unknown) => { readonly value: T }
		readonly jsonSchema: {
			readonly input: () => object
			readonly output: () => object
		}
		readonly types?: { readonly input: T; readonly output: T }
	}
}

/** An output's JSON Schema: typed by its function, never validated (D-45). */
function schemaOf<T>(node: object): StandardSchema<T> {
	const json = (): object => node
	return {
		'~standard': Object.freeze({
			version: 1,
			vendor: 'ultimabase-revenuecat',
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an output is typed by its function, never validated (D-45).
			validate: (value: unknown) => ({ value: value as T }),
			jsonSchema: { input: json, output: json },
		}),
	}
}

const text = { type: 'string' }
const int = { type: 'integer' }
const texts = { type: 'array', items: text }
const list = (name: string) => ({
	type: 'array',
	items: { $ref: `#/$defs/${name}` },
})
const object = (properties: object, description?: string) => ({
	type: 'object',
	description,
	properties,
	required: Object.keys(properties),
})
const keyOf = (typed: Enum | undefined) =>
	typed === undefined ? text : { $ref: `#/$defs/${typed.name}` }

/** The catalog's JSON Schema, its types named by `$defs`. */
function catalogSchema(models: readonly ExposedModel[]): object {
	const enums = (kind: Kind) =>
		models
			.map(({ queries }) => billingModels.get(queries))
			.find((declared) => declared?.kind === kind)?.enums ?? {}
	const subscription = enums('subscription')
	const purchase = enums('purchase')
	const typed = [subscription.product, subscription.price, purchase.product]
	const defs = {
		...Object.fromEntries(
			typed.flatMap((one) => {
				if (one === undefined) return []
				const { name, values, description } = one
				return [[name, { type: 'string', enum: values, description }]]
			}),
		),
		RevenueCatCreditAmount: object({ credit: text, amount: int }),
		RevenueCatPrice: object({
			name: keyOf(subscription.price),
			ids: texts,
			gives: list('RevenueCatCreditAmount'),
		}),
		RevenueCatSubscriptionProduct: object({
			key: keyOf(subscription.product),
			prices: list('RevenueCatPrice'),
		}),
		RevenueCatOneTimeProduct: object({
			key: keyOf(purchase.product),
			ids: texts,
			gives: list('RevenueCatCreditAmount'),
		}),
		RevenueCatCatalog: object(
			{
				subscriptions: list('RevenueCatSubscriptionProduct'),
				purchases: list('RevenueCatOneTimeProduct'),
			},
			'The products on sale, in their declared order.',
		),
	}
	return { $ref: '#/$defs/RevenueCatCatalog', $defs: defs }
}

/** The query `revenueCatCatalog` with `catalog: true`, else none. */
export function catalogFunctions(
	option: unknown,
	models: readonly ExposedModel[],
): readonly FunctionShape[] {
	if (option === undefined || option === false) return []
	if (option !== true) {
		throw new Refused('revenueCatPlugin: catalog is true or false.')
	}
	const query = defineFunction({
		name: 'revenueCatCatalog',
		description: 'The products on sale and their store ids.',
		query: true,
		output: schemaOf<CatalogView>(catalogSchema(models)),
		run: catalog,
	})
	return [query.with({ access: allow.public })]
}
