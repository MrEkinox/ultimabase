// Web Billing's sandbox checkout, driven by a headless browser (D-463 point
// 2): the payer picks a package on the Web Purchase Link and pays with one
// of Stripe's test cards in the Stripe Elements form RevenueCat shows.
import type { Browser } from 'playwright'
import { chromium } from 'playwright'

/** Stripe's test cards: one that pays, one that pays nothing. */
export const cards = {
	pays: '4242424242424242',
	// Saved without a charge, as a trial does, then declined at each charge.
	declinesLater: '4000000000000341',
} as const

let opened: Promise<Browser> | undefined

/** One browser for the file, closed by `closeBrowser`. */
const browser = async (): Promise<Browser> => {
	opened ??= chromium.launch()
	return opened
}

export async function closeBrowser(): Promise<void> {
	if (opened === undefined) return
	const held = await opened
	opened = undefined
	await held.close()
}

/**
 * Buys the package whose button reads `name` at `url`, a payer's sandbox
 * link, with `card`, and keeps the page open until `paid` resolves: what
 * the page shows next is RevenueCat's, the API is what the suite checks.
 */
export async function buy<T>(
	url: string,
	name: RegExp,
	card: string,
	paid: () => Promise<T>,
): Promise<T> {
	const page = await (await browser()).newPage()
	try {
		await page.goto(url)
		// Its text, as the page shows it: a button's label names only its price.
		await page.getByRole('button').filter({ hasText: name }).click()
		const email = page.frameLocator('iframe[title="Secure email input frame"]')
		await email.locator('input[name="email"]').fill('sandbox-payer@example.com')
		const form = page.frameLocator('iframe[title="Secure payment input frame"]')
		await form.locator('input[name="number"]').fill(card)
		await form.locator('input[name="expiry"]').fill('12 / 34')
		await form.locator('input[name="cvc"]').fill('123')
		await form.locator('select[name="country"]').selectOption('FR')
		await page.getByTestId('PayButton').click()
		return await paid()
	} finally {
		await page.close()
	}
}
