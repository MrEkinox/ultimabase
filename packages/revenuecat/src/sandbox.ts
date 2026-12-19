// @ultimabase/revenuecat/sandbox (D-463 point 4): what an application's own
// tests run on against a RevenueCat sandbox, as UltimaBase's nightly suite
// does: App User IDs of the run, their Web Billing link, their events
// posted signed to the webhook, the catalog checked against the code, and
// the run's customers deleted at the end.
import { randomBytes } from 'node:crypto'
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
	/** This run's name, `ub_<time>_<random>`, in each App User ID it makes. */
	readonly run: string
	/** An App User ID of this run, `<run>_<name>`, deleted by `cleanup`. */
	readonly customer: (name: string) => string
	/** Where the customer buys in Web Billing, from `purchaseLink`. */
	readonly purchaseUrl: (customer: string) => string
	/** Throws when the project sells a product the catalog does not name. */
	readonly expectCatalog: (products: readonly Product[]) => Promise<void>
	/**
	 * Posts the events of this run's customers, each once, signed, to the
	 * webhook of the application at `url`, then runs the jobs.
	 */
	readonly deliver: (
		url: string,
		options?: { readonly path?: string },
	) => Promise<void>
	/** Deletes this run's customers from the project. */
	readonly cleanup: () => Promise<void>
}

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
	const run = `ub_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`
	const customers = new Set<string>()
	const posted = new Set<string>()
	return {
		run,
		customer: (name) => {
			const id = `${run}_${name}`
			customers.add(id)
			return id
		},
		purchaseUrl: (customer) => {
			const link = text(
				options.purchaseLink,
				"purchaseLink is a Web Purchase Link's sandbox address.",
			)
			return `${link.replace(/\/?$/u, '/')}${encodeURIComponent(customer)}`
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
