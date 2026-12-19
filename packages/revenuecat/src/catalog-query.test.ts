// The catalog a client reads (D-458 point 8, D-465 point 2):
// `revenueCatCatalog` over GraphQL and REST with `catalog: true`, typed by
// the models' enums, and absent without the option. It has no amount.
import { describe, expect, it } from 'vitest'
import { revenueCat } from './calls.ts'
import { revenueCatApp, revenueCatTest } from './test/app.ts'

const gems = (amount: number) => [{ credit: 'gems', amount }]

const expected = {
	subscriptions: [
		{
			key: 'pro',
			prices: [
				{
					name: 'monthly',
					ids: ['pro_month', 'pro_month_v2'],
					gives: gems(100),
				},
				{ name: 'yearly', ids: ['pro_year'], gives: [] },
			],
		},
	],
	purchases: [{ key: 'gemPack', ids: ['gems_500'], gives: gems(500) }],
}

const selection = `{ revenueCatCatalog {
	subscriptions { key prices { name ids gives { credit amount } } }
	purchases { key ids gives { credit amount } }
} }`

async function graphql(url: string, query: string): Promise<unknown> {
	const response = await fetch(`${url}/graphql`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ query }),
	})
	return response.json()
}

/** A field's type as GraphQL prints it, such as `Plan!` or `[X!]!`. */
const printed = (type: unknown): string => {
	if (typeof type !== 'object' || type === null) return ''
	const kind: unknown = Reflect.get(type, 'kind')
	const name: unknown = Reflect.get(type, 'name')
	const inner: unknown = Reflect.get(type, 'ofType')
	if (kind === 'NON_NULL') return `${printed(inner)}!`
	if (kind === 'LIST') return `[${printed(inner)}]`
	return typeof name === 'string' ? name : ''
}

const kinded = 'kind name'
const typeOf = `${kinded} ofType { ${kinded} ofType { ${kinded} ofType { ${kinded} } } }`

/** Each field of a GraphQL type, by name, with its printed type. */
async function fieldsOf(
	url: string,
	type: string,
): Promise<Record<string, string>> {
	const answer = await graphql(
		url,
		`{ __type(name: "${type}") { fields { name type { ${typeOf} } } } }`,
	)
	const list: unknown = Reflect.get(
		Reflect.get(Reflect.get(Object(answer), 'data'), '__type'),
		'fields',
	)
	if (!Array.isArray(list)) throw new Error(`No type ${type}.`)
	return Object.fromEntries(
		list.map((field: unknown) => [
			String(Reflect.get(Object(field), 'name')),
			printed(Reflect.get(Object(field), 'type')),
		]),
	)
}

describe('with catalog: true', () => {
	const { app, lines } = revenueCatApp({ catalog: true }, undefined, true)
	const test = revenueCatTest(app, lines)

	it('serves the catalog over GraphQL and REST, as revenueCat.catalog()', async () => {
		expect(await graphql(test.url, selection)).toStrictEqual({
			data: { revenueCatCatalog: expected },
		})
		const response = await fetch(`${test.url}/api/functions/revenueCatCatalog`)
		expect(response.status).toBe(200)
		expect(await response.json()).toStrictEqual(expected)
		expect(revenueCat.catalog()).toStrictEqual(expected)
	})

	it('types the keys and price names by the models’ enums', async () => {
		expect(
			await fieldsOf(test.url, 'RevenueCatSubscriptionProduct'),
		).toStrictEqual({ key: 'Plan!', prices: '[RevenueCatPrice!]!' })
		expect(await fieldsOf(test.url, 'RevenueCatPrice')).toStrictEqual({
			name: 'Period!',
			ids: '[String!]!',
			gives: '[RevenueCatCreditAmount!]!',
		})
		expect(await fieldsOf(test.url, 'RevenueCatOneTimeProduct')).toMatchObject({
			key: 'Pack!',
		})
	})
})

describe('without the option', () => {
	const { app, lines } = revenueCatApp({}, undefined, true)
	const test = revenueCatTest(app, lines)

	it('serves no catalog query', async () => {
		expect(await graphql(test.url, selection)).toMatchObject({
			errors: [
				{ message: 'Cannot query field "revenueCatCatalog" on type "Query".' },
			],
		})
		const response = await fetch(`${test.url}/api/functions/revenueCatCatalog`)
		expect(response.status).toBe(404)
	})
})
