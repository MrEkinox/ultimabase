// `revenueCatPlugin(options)` (D-457): what it refuses at start, its options,
// the application's billing models and the catalog against them.
import { httpPlugin } from '@ultimabase/http'
import { jobsPlugin } from '@ultimabase/jobs'
import { allow, defineApp, defineEnum, defineModel, memory } from 'ultimabase'
import { quietRuns } from 'ultimabase/internal'
import { describe, expect, it } from 'vitest'
import { definePurchase, defineSubscription } from './billing.ts'
import { revenueCat } from './calls.ts'
import type { RevenueCatOptions } from './plugin.ts'
import { revenueCatPlugin } from './plugin.ts'
import { defineProduct } from './product.ts'
import {
	Balance,
	CreditHistory,
	gemPack,
	gems,
	pro,
	Purchases,
	Subscriptions,
	User,
} from './test/app.ts'
import { fakeRevenueCat } from './testing.ts'

/** Starts, then stops, an application with these models and options. */
async function started(
	models: Parameters<typeof defineApp>[0]['models'],
	options: Partial<RevenueCatOptions> | object = {},
): Promise<void> {
	const fake = fakeRevenueCat()
	const app = defineApp({
		database: memory(),
		models,
		plugins: [
			httpPlugin({ port: 0 }),
			jobsPlugin({ jobs: [] }),
			revenueCatPlugin({
				projectId: fake.projectId,
				keys: { secret: fake.secret, webhook: fake.webhookSecret },
				products: [],
				...options,
			}),
		],
	})
	const runs = quietRuns(app)
	if (runs === undefined) throw new Error('No runs.')
	const running = runs.on(memory())
	try {
		await running.start()
	} finally {
		await running.stop()
	}
}

/** Starts an application whose revenueCatPlugin gets these wrong options. */
const wrong = (options: object) => started([User], options)

const payer = () => User
const Team = defineModel({
	name: 'Team',
	fields: (f) => ({ name: f.string() }),
})
const TeamPack = definePurchase({ name: 'TeamPack', payer: () => Team })
const credits = [User, Balance, CreditHistory]

describe('revenueCatPlugin’s start', () => {
	it('makes a call outside a running application a bug', async () => {
		await started([User])
		await expect(revenueCat.sync({ id: 'ada' })).rejects.toThrow(
			'revenueCat.sync runs while an application with revenueCatPlugin() runs.',
		)
	})

	it('refuses options it does not take', async () => {
		await expect(wrong({ currency: 'eur' })).rejects.toThrow(
			/^revenueCatPlugin takes no currency\.$/u,
		)
		await expect(wrong({ projectId: 'app123' })).rejects.toThrow(
			"revenueCatPlugin: projectId is the project's id, proj….",
		)
		await expect(wrong({ products: gemPack })).rejects.toThrow(
			"revenueCatPlugin: products lists defineProduct's products.",
		)
		await expect(wrong({ webhookPath: 'webhooks' })).rejects.toThrow(
			'revenueCatPlugin: webhookPath is a path, as /webhooks/revenuecat.',
		)
	})

	it('refuses keys that are not a secret key and a signing secret', async () => {
		const webhook = 'a-signing-secret-of-the-dashboard'
		// A public SDK key, as the apps hold.
		await expect(
			wrong({ keys: { secret: 'appl_public', webhook } }),
		).rejects.toThrow(
			'revenueCatPlugin: keys.secret is a RevenueCat v2 secret key, sk_….',
		)
		await expect(
			wrong({ keys: { secret: 'sk_x', webhook: 'short' } }),
		).rejects.toThrow(
			"revenueCatPlugin: keys.webhook is the webhook's signing secret, from RevenueCat's dashboard.",
		)
		await expect(
			wrong({ keys: { secret: 'sk_x', webhook, public: 'appl_x' } }),
		).rejects.toThrow(/^revenueCatPlugin's keys takes no public\.$/u)
	})

	it('refuses two models of one kind, and two payer models', async () => {
		const second = defineSubscription({ name: 'Second', payer })
		await expect(started([User, Subscriptions, second])).rejects.toThrow(
			'models lists two models defineSubscription returned: an application has one.',
		)
		await expect(
			started([User, Team, Subscriptions, TeamPack]),
		).rejects.toThrow(
			'Subscription and TeamPack name one payer model: User or Team.',
		)
		await expect(started([User, Balance])).rejects.toThrow(
			'Balance needs its history: declare it with defineCreditHistory.',
		)
	})

	it('refuses a billing model whose access opens a create or an update', async () => {
		const opened = [
			[
				'OpenAll',
				defineSubscription({ name: 'OpenAll', payer }).with({
					access: allow.public,
				}),
			],
			[
				'OpenWrite',
				definePurchase({ name: 'OpenWrite', payer }).with({
					access: { read: allow.public, write: allow.public },
				}),
			],
		] as const
		for (const [name, model] of opened) {
			await expect(started([User, model])).rejects.toThrow(
				`${name}: only the RevenueCat plugin creates and updates it, so its access has no create, update or write rule, as { read: … }.`,
			)
		}
		// Reading and deleting stay the application's rules (D-425).
		const closed = defineSubscription({ name: 'Closed', payer }).with({
			access: {
				read: allow.public,
				write: allow.readOnly,
				delete: allow.public,
			},
		})
		await expect(started([User, closed])).resolves.toBeUndefined()
	})

	it('refuses a product no model records', async () => {
		await expect(started([User], { products: [pro] })).rejects.toThrow(
			'pro is a subscription: declare its model with defineSubscription.',
		)
		await expect(
			started([User, Purchases], { products: [gemPack] }),
		).rejects.toThrow(
			'gemPack gives credits: declare their model with defineBalance.',
		)
		await expect(
			started([User, Subscriptions], { products: [pro] }),
		).rejects.toThrow(
			'pro gives credits: declare their model with defineBalance.',
		)
	})

	it('refuses enums that miss a key or a price name of the catalog', async () => {
		const products = [pro, gemPack]
		const narrow = [
			[
				defineSubscription({
					name: 'NarrowPlan',
					payer,
					product: defineEnum('LegacyOnly', ['legacy']),
				}),
				"defineSubscription(NarrowPlan): product misses 'pro', a key of the catalog.",
			],
			[
				defineSubscription({
					name: 'NarrowPeriod',
					payer,
					price: defineEnum('MonthlyOnly', ['monthly']),
				}),
				"defineSubscription(NarrowPeriod): price misses 'yearly', a price name of the catalog.",
			],
			[
				definePurchase({
					name: 'NarrowPack',
					payer,
					product: defineEnum('PosterOnly', ['poster']),
				}),
				"definePurchase(NarrowPack): product misses 'gemPack', a key of the catalog.",
			],
		] as const
		for (const [model, refusal] of narrow) {
			const others = refusal.startsWith('definePurchase')
				? [Subscriptions]
				: [Purchases]
			await expect(
				started([...credits, ...others, model], { products }),
			).rejects.toThrow(refusal)
		}
	})

	it('refuses a key twice, and a store id in two prices', async () => {
		const again = defineProduct({ key: 'pro', ids: ['pro_lifetime'] })
		await expect(
			started([...credits, Subscriptions, Purchases], {
				products: [pro, again],
			}),
		).rejects.toThrow('revenueCatPlugin: two products have the key pro.')
		const pack = defineProduct({
			key: 'gemPack',
			ids: ['pro_year'],
			gives: [gems(1)],
		})
		await expect(
			started([...credits, Subscriptions, Purchases], {
				products: [pro, pack],
			}),
		).rejects.toThrow(
			'revenueCatPlugin: pro_year is in pro.yearly and in gemPack; a store id names one price.',
		)
	})
})
