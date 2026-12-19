// @ultimabase/revenuecat/sandbox (D-463 point 4): what an application's own
// tests run on against a RevenueCat sandbox, as UltimaBase's nightly suite
// does: the test's payers, their Web Billing link, their events posted
// signed to the webhook, the catalog checked against the code, and the
// payers' customers deleted at the end.
import { runJobs } from '@ultimabase/testing'
import { Refused } from 'ultimabase'
import { environments } from './api.ts'
import { differences } from './catalog.ts'
import { revenueCat } from './client.ts'
import { ownKeys } from './keys.ts'
import type { Product } from './product.ts'
import { placeIds } from './product.ts'
import { postEvent } from './testing.ts'

/** What `revenueCatSandbox` takes. */
export interface RevenueCatSandboxOptions {
	readonly projectId: string
	/** The project's secret key; `undefined` is refused, as an unset variable. */
	readonly secret: string | undefined
	/** The webhook secret of the application's `revenueCatPlugin`. */
	readonly webhook: string
	/** A Web Purchase Link's sandbox address, `https://pay.rev.cat/sandbox/…/`. */
	readonly purchaseLink?: string
}

/**
 * A RevenueCat sandbox, and what a test does there. Its helpers need no
 * `this`: `const { deliver, cleanup } = sandbox` works.
 */
export interface RevenueCatSandbox {
	/**
	 * The payer's App User ID, its id: its events are delivered, and its
	 * customer deleted by `cleanup`.
	 */
	readonly customer: (payer: Payer) => string
	/** Where the payer buys in Web Billing, from `purchaseLink`; as `customer`. */
	readonly purchaseUrl: (payer: Payer) => string
	/** Throws when the project sells a product the catalog does not name. */
	readonly expectCatalog: (products: readonly Product[]) => Promise<void>
	/**
	 * Posts the events of the payers' customers, each once, signed, to the
	 * webhook of the application at `url`, then runs the jobs.
	 */
	readonly deliver: (
		url: string,
		options?: { readonly path?: string },
	) => Promise<void>
	/** Deletes the payers' customers from the project. */
	readonly cleanup: () => Promise<void>
}

/** A payer, as `revenueCat`'s calls take it. */
type Payer = { readonly id: string }

const entry = 'revenueCatSandbox'

const text = (value: unknown, what: string): string => {
	if (typeof value === 'string' && value !== '') return value
	throw new Refused(`${entry}: ${what}`)
}

/** A RevenueCat sandbox for tests that run against it. */
export function revenueCatSandbox(
	options: RevenueCatSandboxOptions,
): RevenueCatSandbox {
	ownKeys(entry, options, ['projectId', 'secret', 'webhook', 'purchaseLink'])
	const projectId = text(
		options.projectId,
		"projectId is the project's id, proj….",
	)
	const secret = text(
		options.secret,
		"secret is the project's secret key, sk_…: set it in the environment that runs these tests.",
	)
	const webhook = text(
		options.webhook,
		"webhook is the webhook secret of the application's revenueCatPlugin.",
	)
	const client = revenueCat(projectId, secret)
	const customers = new Set<string>()
	const posted = new Set<string>()
	const track = ({ id }: Payer): string => {
		customers.add(text(id, 'a payer has an id.'))
		return id
	}
	return {
		customer: track,
		purchaseUrl: (payer) => {
			const link = text(
				options.purchaseLink,
				"purchaseLink is a Web Purchase Link's sandbox address.",
			)
			return `${link.replace(/\/?$/u, '/')}${encodeURIComponent(track(payer))}`
		},
		expectCatalog: async (products) => {
			const found = await differences(client, placeIds(products))
			if (found.unknown.length === 0 && found.missing.length === 0) return
			throw new Error(
				`The sandbox differs from the catalog: ${JSON.stringify(found)}.`,
			)
		},
		deliver: async (url, { path } = {}) => {
			for (const customer of customers) {
				for (const environment of environments) {
					const events = await client.events(customer, environment, null)
					for (const { id, type, body } of events.toReversed()) {
						if (posted.has(id)) continue
						const payload = JSON.stringify({
							api_version: '1.0',
							event: { ...body, id, type },
						})
						const answer = await postEvent(url, payload, {
							secret: webhook,
							path,
						})
						if (!answer.ok) {
							throw new Error(
								`The webhook answered ${String(answer.status)} to ${type}.`,
							)
						}
						posted.add(id)
					}
				}
			}
			await runJobs()
		},
		cleanup: async () => {
			for (const customer of customers) await client.deleteCustomer(customer)
			customers.clear()
		},
	}
}
