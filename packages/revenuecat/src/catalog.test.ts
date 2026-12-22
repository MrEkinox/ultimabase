// `checkRevenueCatCatalog` (D-458 points 5 and 6), the deploy script's
// check: it prints what differs from the project, and throws over an active
// product the catalog does not name.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkRevenueCatCatalog } from './catalog.ts'
import { defineProduct } from './product.ts'
import { fakeProject, gemPack, pro } from './test/app.ts'

afterEach(() => {
	vi.restoreAllMocks()
})

const fake = fakeProject()
const old = defineProduct({ key: 'old', ids: ['gems_old'] })

/** What the check printed, a line each, and its result or error. */
async function checked(products: readonly object[], options: object = {}) {
	const printed: string[] = []
	vi.spyOn(process.stdout, 'write').mockImplementation((line) => {
		printed.push(String(line))
		return true
	})
	const done = await checkRevenueCatCatalog({
		projectId: fake.projectId,
		secret: fake.secret,
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a script's catalog, checked by the call.
		products: products as never,
		...options,
	}).catch((error: unknown) => error)
	vi.restoreAllMocks()
	return { printed, done }
}

describe('checkRevenueCatCatalog', () => {
	it('throws over an active product the catalog does not name', async () => {
		const { printed, done } = await checked([pro, gemPack])
		expect(printed).toStrictEqual([
			'✖ gems_old is active in RevenueCat and in no product of the catalog\n',
		])
		expect(done).toStrictEqual(
			new Error(
				'checkRevenueCatCatalog: 1 active product(s) of RevenueCat are not in the catalog.',
			),
		)
	})

	it('warns about a product RevenueCat lacks yet, and passes', async () => {
		const soon = defineProduct({ key: 'soon', ids: ['gems_2000'] })
		const { printed, done } = await checked([pro, gemPack, old, soon])
		expect(printed).toStrictEqual([
			'⚠ gems_2000 is in the catalog and not in RevenueCat yet\n',
		])
		expect(done).toStrictEqual({ unknown: [], missing: ['gems_2000'] })
	})

	it('says when the catalog is up to date, and ignores an inactive product', async () => {
		fake.products.push({
			id: 'prod_gone',
			store_identifier: 'gems_gone',
			type: 'consumable',
			state: 'inactive',
		})
		const { printed, done } = await checked([pro, gemPack, old])
		fake.products.pop()
		expect(printed).toStrictEqual(['RevenueCat catalog: up to date.\n'])
		expect(done).toStrictEqual({ unknown: [], missing: [] })
	})

	it('refuses a key that is not a secret key, and a project that is none', async () => {
		expect((await checked([], { secret: 'appl_x' })).done).toHaveProperty(
			'message',
			'checkRevenueCatCatalog: secret is a RevenueCat v2 secret key, sk_….',
		)
		expect((await checked([], { projectId: 'app1' })).done).toHaveProperty(
			'message',
			"checkRevenueCatCatalog: projectId is the project's id, proj….",
		)
	})
})
