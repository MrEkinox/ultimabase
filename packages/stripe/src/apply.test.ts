// `applyStripeCatalog` (D-372 point 4): a deploy script prints the plan, a
// line a change, and applies it unless it runs dry.
import { describe, expect, it, vi } from 'vitest'
import { addFake, gatewayOf } from './accounts.ts'
import type { Amount } from './amounts.ts'
import { type StripeCatalogOptions, applyStripeCatalog } from './apply.ts'
import { defineProduct } from './product.ts'
import { fakeStripe } from './testing.ts'

const pro = defineProduct({
	key: 'pro',
	name: 'Pro',
	prices: { monthly: { amount: 9_90, every: 'month' } },
})

const options = (secret: string | undefined): StripeCatalogOptions => ({
	secret,
	currency: 'eur',
	products: [pro],
	portal: { returnUrl: 'https://app.test/shop' },
})

/** `applyStripeCatalog` with wrong options: spread, they keep the type. */
const refused = (wrong: object) =>
	applyStripeCatalog({ ...options('sk_test_x'), ...wrong })

/** What `applyStripeCatalog` printed. */
const printed = async (run: () => Promise<void>) => {
	const lines: string[] = []
	vi.spyOn(process.stdout, 'write').mockImplementation((line) => {
		lines.push(String(line))
		return true
	})
	await run()
	return lines.join('')
}

const inOne = (key: string, amount: Amount) =>
	defineProduct({
		key,
		name: key,
		prices: { monthly: { amount, every: 'month' } },
	})

describe('applyStripeCatalog', () => {
	it('prints the plan and applies it, once', async () => {
		const fake = fakeStripe()
		expect(
			await printed(() =>
				applyStripeCatalog({ ...options(fake.secret), dryRun: false }),
			),
		).toBe(`Stripe catalog (test mode): 3 changes:
  create the product pro: "Pro"
  create the price pro.monthly: 9.90 EUR every month
  create the customer portal configuration
Stripe catalog: applied.
`)
		expect(fake.prices.get('price_2')).toMatchObject({
			taxBehavior: 'inclusive',
		})
		expect(await printed(() => applyStripeCatalog(options(fake.secret)))).toBe(
			'Stripe catalog (test mode): up to date.\n',
		)
		expect(
			await printed(() =>
				applyStripeCatalog({
					...options(fake.secret),
					portal: { returnUrl: 'https://app.test/account' },
				}),
			),
		).toBe(`Stripe catalog (test mode): 1 change:
  update the customer portal configuration bpc_3
Stripe catalog: applied.
`)
	})

	it('changes nothing in a dry run', async () => {
		const fake = fakeStripe()
		expect(
			await printed(() =>
				applyStripeCatalog({
					...options(fake.secret),
					taxBehavior: 'exclusive',
					dryRun: true,
				}),
			),
		).toContain('Stripe catalog (test mode): 3 changes, dry run:')
		expect(fake.products.size).toBe(0)
	})

	it.each(['sk_live_fake', 'rk_live_fake'])(
		'names a live key, %s',
		async (key) => {
			const fake = fakeStripe()
			// A live key of the fake: what is printed reads the key alone.
			addFake(key, gatewayOf(fake.secret))
			expect(
				await printed(() =>
					applyStripeCatalog({ ...options(key), dryRun: true }),
				),
			).toContain('Stripe catalog (live mode): 3 changes, dry run:')
		},
	)

	it('refuses options Stripe would refuse, naming the option', async () => {
		for (const secret of [undefined, 'pk_live_x']) {
			await expect(refused({ secret })).rejects.toThrow(
				'applyStripeCatalog: secret is a secret or restricted key, sk_… or rk_….',
			)
		}
		await expect(refused({ currency: 'EUR' })).rejects.toThrow(
			'applyStripeCatalog: currency is a lowercase ISO code, as eur.',
		)
		await expect(refused({ taxBehavior: 'included' })).rejects.toThrow(
			"applyStripeCatalog: taxBehavior is 'inclusive' or 'exclusive'.",
		)
		await expect(refused({ products: pro })).rejects.toThrow(
			'applyStripeCatalog: products lists what defineProduct returns.',
		)
		await expect(refused({ products: [pro, pro] })).rejects.toThrow(
			'applyStripeCatalog: two products have the key pro.',
		)
		await expect(
			refused({ products: [inOne('max', { gbp: 17_90 })] }),
		).rejects.toThrow(
			'applyStripeCatalog: max.monthly has no amount in eur, the default currency.',
		)
		// The portal moves a payer between them, whichever comes first.
		const max = inOne('max', { eur: 19_90, gbp: 17_90 })
		for (const products of [
			[pro, max],
			[max, pro],
		]) {
			await expect(refused({ products })).rejects.toThrow(
				'applyStripeCatalog: pro.monthly has no amount in gbp, which max.monthly has: give every subscription price the same currencies.',
			)
		}
		await expect(refused({ dry: true })).rejects.toThrow(
			'applyStripeCatalog takes no dry.',
		)
		// A misspelt `key` holds a secret: the message never quotes it.
		await expect(refused({ key: 'sk_test_quoted' })).rejects.toThrow(
			/^applyStripeCatalog takes no key\.$/u,
		)
		await expect(refused({ portal: {} })).rejects.toThrow(
			'portal: returnUrl is an absolute URL.',
		)
		await expect(
			refused({
				portal: { returnUrl: 'https://app.test', termsUrl: '/terms' },
			}),
		).rejects.toThrow('portal: termsUrl is an absolute URL.')
		await expect(
			refused({ portal: { returnUrl: 'https://app.test', cancel: 'never' } }),
		).rejects.toThrow("portal: cancel is 'atPeriodEnd' or 'now'.")
		await expect(
			refused({ portal: { returnUrl: 'https://app.test', upgrades: 1 } }),
		).rejects.toThrow("portal: upgrades is 'invoiceNow' or 'nextInvoice'.")
		for (const cancelReasons of [[], ['bored'], 'unused']) {
			await expect(
				refused({ portal: { returnUrl: 'https://app.test', cancelReasons } }),
			).rejects.toThrow("portal: cancelReasons lists some of 'too_expensive',")
		}
	})
})
