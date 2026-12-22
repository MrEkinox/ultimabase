// The catalog compared with RevenueCat (D-458 points 5 and 6): the deploy
// script's `checkRevenueCatCatalog`, which stops a deploy over an active
// product the code does not name, and the daily job's log of the same.
import { Refused } from 'ultimabase'
import type { RevenueCatClient } from './client.ts'
import { revenueCat } from './client.ts'
import { checkSecret, ownKeys } from './keys.ts'
import type { Product } from './product.ts'
import { placeIds } from './product.ts'

/** What `checkRevenueCatCatalog` compares. */
export interface RevenueCatCatalogOptions {
	readonly projectId: string
	readonly secret: string
	readonly products: readonly Product[]
}

/** What differs between the catalog and the project. */
export interface Differences {
	/** Active in RevenueCat, named by no product of the catalog. */
	readonly unknown: readonly string[]
	/** Named by the catalog, absent from RevenueCat: created later. */
	readonly missing: readonly string[]
}

/** The project's store ids the catalog lacks, and the reverse. */
export async function differences(
	client: RevenueCatClient,
	placed: ReadonlyMap<string, unknown>,
): Promise<Differences> {
	const products = await client.products()
	const all = new Set(products.map((one) => one.store_identifier))
	const active = new Set(
		products
			.filter((one) => one.state === 'active')
			.map((one) => one.store_identifier),
	)
	return {
		unknown: [...active].filter((id) => !placed.has(id)).toSorted(),
		missing: [...placed.keys()].filter((id) => !all.has(id)).toSorted(),
	}
}

const print = (line: string): void => {
	process.stdout.write(`${line}\n`)
}

const entry = 'checkRevenueCatCatalog'

/**
 * Prints what differs between the catalog and the RevenueCat project, and
 * throws when the project has an active product no product names.
 */
export async function checkRevenueCatCatalog(
	options: RevenueCatCatalogOptions,
): Promise<Differences> {
	ownKeys(entry, options, ['projectId', 'secret', 'products'])
	const { projectId, secret, products } = options
	checkSecret(`${entry}: secret`, secret)
	if (typeof projectId !== 'string' || !projectId.startsWith('proj')) {
		throw new Refused(`${entry}: projectId is the project's id, proj….`)
	}
	const found = await differences(
		revenueCat(projectId, secret),
		placeIds(products),
	)
	for (const id of found.missing) {
		print(`⚠ ${id} is in the catalog and not in RevenueCat yet`)
	}
	for (const id of found.unknown) {
		print(`✖ ${id} is active in RevenueCat and in no product of the catalog`)
	}
	if (found.unknown.length > 0) {
		throw new Error(
			`${entry}: ${String(found.unknown.length)} active product(s) of RevenueCat are not in the catalog.`,
		)
	}
	if (found.missing.length === 0) print('RevenueCat catalog: up to date.')
	return found
}
