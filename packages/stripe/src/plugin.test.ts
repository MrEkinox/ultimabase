// `stripePlugin(options)` (D-371): what it checks at start (D-372 point 5,
// D-373), the catalog it compares with Stripe, an application without keys,
// and one subscription per payer.
import { httpPlugin } from '@ultimabase/http'
import { jobsPlugin } from '@ultimabase/jobs'
import { runJobs } from '@ultimabase/testing'
import { allow, defineApp, defineEnum, defineModel, memory } from 'ultimabase'
import { quietRuns } from 'ultimabase/internal'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	defineBalance,
	defineCreditHistory,
	definePurchase,
	defineSubscription,
} from './billing.ts'
import type { StripeOptions } from './index.ts'
import { stripe, stripePlugin } from './index.ts'
import {
	billingTest,
	Balance,
	billingApp,
	CreditHistory,
	gemPack,
	M,
	pro,
	Purchase,
	Subscription,
	team,
	urls,
	User,
} from './test/billing-app.ts'
import { addFake, gatewayOf } from './accounts.ts'
import { duplicateJob } from './duplicates.ts'
import { fakeStripe, postEvent, thinEvent } from './testing.ts'

afterEach(() => {
	vi.unstubAllEnvs()
})

const signUp = () => User.create({ data: { email: 'ada@example.com' } }, M)
const checkout = () =>
	stripe.checkout({ payer: { id: 'x' }, product: team, ...urls })

/** Starts, then stops, an application with these models and options. */
async function started(
	models: Parameters<typeof defineApp>[0]['models'],
	options: Partial<StripeOptions> = {},
): Promise<void> {
	const fake = fakeStripe()
	const app = defineApp({
		database: memory(),
		models,
		plugins: [
			httpPlugin({ port: 0 }),
			jobsPlugin({ jobs: [] }),
			stripePlugin({
				keys: { secret: fake.secret, webhook: fake.webhookSecret },
				currency: 'eur',
				products: [],
				portal: { returnUrl: 'https://app.test/account' },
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

/** Starts an application whose stripePlugin gets these wrong options. */
const wrong = (options: object) => started([User], options)

const payer = () => User
const Team = defineModel({
	name: 'Team',
	fields: (f) => ({ name: f.string() }),
})
const TeamBalance = defineBalance({ name: 'TeamBalance', owner: () => Team })
const TeamHistory = defineCreditHistory({
	name: 'TeamHistory',
	owner: () => Team,
})
const SecondSubscription = defineSubscription({
	name: 'SecondSubscription',
	payer: () => User,
})
const NarrowPlan = defineSubscription({
	name: 'NarrowPlan',
	payer: () => User,
	product: defineEnum('ProOnly', ['pro']),
})
const NarrowPeriod = defineSubscription({
	name: 'NarrowPeriod',
	payer: () => User,
	price: defineEnum('MonthlyOnly', ['monthly']),
})
const NarrowPack = definePurchase({
	name: 'NarrowPack',
	payer: () => User,
	product: defineEnum('PosterOnly', ['poster']),
})

// A payer the application did not give stripePayer().
const Member = defineModel({
	name: 'Member',
	fields: (f) => ({ email: f.string() }),
})
const MemberPlan = defineSubscription({
	name: 'MemberPlan',
	payer: () => Member,
})
const MemberPack = definePurchase({ name: 'MemberPack', payer: () => Member })

describe('stripePlugin’s start', () => {
	it('refuses a payer without stripePayer() in its use', async () => {
		for (const billing of [MemberPlan, MemberPack]) {
			await expect(started([Member, billing])).rejects.toThrow(
				'Member pays at Stripe: add stripePayer() to its use.',
			)
		}
	})

	it('refuses keys that are not a secret key and a signing secret', async () => {
		// A publishable key, and a restricted key without its mode.
		for (const secret of ['pk_test_x', 'rk_x']) {
			const keys = { secret, webhook: 'whsec_x' }
			await expect(started([User], { keys })).rejects.toThrow(
				'stripePlugin: keys.secret is a secret or restricted key, sk_… or rk_….',
			)
		}
		await expect(
			started([User], { keys: { secret: 'sk_test_x', webhook: 'x' } }),
		).rejects.toThrow(
			'stripePlugin: keys.webhook is the signing secret, whsec_….',
		)
	})

	it('refuses options it does not take', async () => {
		await expect(wrong({ currency: 'EUR' })).rejects.toThrow(
			'stripePlugin: currency is a lowercase ISO code, as eur.',
		)
		await expect(wrong({ customer: 'email' })).rejects.toThrow(
			'stripePlugin: customer is (payer) => its profile.',
		)
		await expect(wrong({ oneSubscription: 'yes' })).rejects.toThrow(
			'stripePlugin: oneSubscription is true or false.',
		)
		await expect(wrong({ catalog: 'yes' })).rejects.toThrow(
			'stripePlugin: catalog is true or false.',
		)
		await expect(wrong({ webhookPath: 'webhooks' })).rejects.toThrow(
			'stripePlugin: webhookPath is a path, as /webhooks/stripe.',
		)
		await expect(wrong({ trial: 7 })).rejects.toThrow('takes no trial')
		await expect(wrong({ key: 'sk_test_quoted' })).rejects.toThrow(
			/^stripePlugin takes no key\.$/u,
		)
		await expect(wrong({ risk: { refund: 'always' } })).rejects.toThrow(
			"stripePlugin's risk takes no refund.",
		)
		await expect(
			wrong({ risk: { earlyFraudWarning: 'cancel' } }),
		).rejects.toThrow(
			"stripePlugin: risk.earlyFraudWarning is 'refundAndCancel'.",
		)
		await expect(wrong({ risk: { dispute: true } })).rejects.toThrow(
			"stripePlugin: risk.dispute is 'cancel'.",
		)
	})

	it('refuses two models of one kind, and a payer not in the models', async () => {
		await expect(
			started([User, Subscription, SecondSubscription]),
		).rejects.toThrow(
			'models lists two models defineSubscription returned: an application has one.',
		)
		await expect(started([Subscription])).rejects.toThrow(
			'Subscription.payer: its target is not in models.',
		)
	})

	it('refuses a billing model whose access opens a create or an update', async () => {
		const stripeOnly = 'only the Stripe plugin creates and updates it'
		const opened = [
			[
				defineSubscription({ name: 'OpenAll', payer }).with({
					access: allow.public,
				}),
				`OpenAll: ${stripeOnly}`,
			],
			[
				definePurchase({ name: 'OpenWrite', payer }).with({
					access: { read: allow.public, write: allow.public },
				}),
				`OpenWrite: ${stripeOnly}`,
			],
			[
				defineBalance({ name: 'OpenUpdate', owner: payer }).with({
					access: { update: ({ caller }) => caller.kind === 'user' },
				}),
				// The ledger's models are every plugin's that gives credits (D-462).
				'OpenUpdate: only grant, spend and the payment plugins write it',
			],
		] as const
		for (const [model, refusal] of opened) {
			await expect(started([User, model])).rejects.toThrow(
				`${refusal}, so its access has no create, update or write rule, as { read: … }.`,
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

	it('refuses credits owned by another model than the purchases’ payer', async () => {
		await expect(started([User, Team, Purchase, TeamBalance])).rejects.toThrow(
			"TeamBalance's owner and Purchase's payer are one model.",
		)
		await expect(started([User, Team, Balance, TeamHistory])).rejects.toThrow(
			"Balance's owner and TeamHistory's owner are one model.",
		)
		await expect(started([User, Balance])).rejects.toThrow(
			'Balance needs its history: declare it with defineCreditHistory.',
		)
	})

	it('refuses a product no model records', async () => {
		await expect(started([User], { products: [pro] })).rejects.toThrow(
			'pro is a subscription: declare its model with defineSubscription.',
		)
		await expect(
			started([User, Purchase], { products: [gemPack] }),
		).rejects.toThrow(
			'gemPack gives credits: declare their model with defineBalance.',
		)
		await expect(
			started([User, Subscription], { products: [pro] }),
		).rejects.toThrow(
			'pro gives credits: declare their model with defineBalance.',
		)
	})

	it('refuses enums that miss a key or a price name of the catalog', async () => {
		const credits = [User, Balance, CreditHistory]
		const products = [pro, team, gemPack]
		await expect(
			started([...credits, NarrowPlan], { products }),
		).rejects.toThrow(
			"defineSubscription(NarrowPlan): product misses 'team', a key of the catalog.",
		)
		await expect(
			started([...credits, NarrowPeriod], { products }),
		).rejects.toThrow(
			"defineSubscription(NarrowPeriod): price misses 'yearly', a price name of the catalog.",
		)
		await expect(
			started([...credits, NarrowPack], { products: [gemPack] }),
		).rejects.toThrow(
			"definePurchase(NarrowPack): product misses 'gemPack', a key of the catalog.",
		)
	})
})

describe('the billing models', () => {
	it('refuse a field the plugin adds, and a payer that is not a thunk', () => {
		expect(() =>
			defineSubscription({
				name: 'Taken',
				payer: () => User,
				fields: (f) => ({ status: f.string() }),
			}),
		).toThrow(
			'defineSubscription(Taken): status is a field defineSubscription adds.',
		)
		expect(() => {
			Reflect.apply(definePurchase, undefined, [{ name: 'Loose', payer: User }])
		}).toThrow('definePurchase(Loose): payer is () => its model.')
		expect(() => {
			Reflect.apply(defineBalance, undefined, [
				{ name: 'Open', owner: () => User, access: {} },
			])
		}).toThrow('Open: the definition takes no access')
	})

	it('refuse a product or a price that is not a defineEnum', () => {
		expect(() => {
			Reflect.apply(defineSubscription, undefined, [
				{ name: 'Listed', payer: () => User, price: ['monthly'] },
			])
		}).toThrow('defineSubscription(Listed): price is a defineEnum.')
		expect(() => {
			Reflect.apply(definePurchase, undefined, [
				{ name: 'Named', payer: () => User, product: 'gemPack' },
			])
		}).toThrow('definePurchase(Named): product is a defineEnum.')
	})
})

describe('the server calls', () => {
	it('run while the application runs, not after it stopped', async () => {
		const notRunning =
			'stripe.checkout runs while an application with stripePlugin() runs.'
		await expect(checkout()).rejects.toThrow(notRunning)
		await started([User])
		await expect(checkout()).rejects.toThrow(notRunning)
	})
})

describe.each([
	{
		when: 'outside development, with a restricted key',
		env: 'test',
		key: 'rk_test',
	},
	{
		when: 'in development, with a live key',
		env: 'development',
		key: 'sk_live',
	},
	{
		when: 'in development, with a restricted live key',
		env: 'development',
		key: 'rk_live',
	},
])('$when', ({ env, key }) => {
	beforeEach(() => {
		vi.stubEnv('NODE_ENV', env)
	})
	const secret = `${key}_${crypto.randomUUID()}`
	const { app, fake, lines } = billingApp({
		keys: { secret, webhook: 'whsec_test' },
	})
	// The fake's account, reached by this key.
	addFake(secret, gatewayOf(fake.secret))
	billingTest(app)

	it('lists how the Stripe catalog differs, and changes nothing', () => {
		expect(fake.products.size).toBe(0)
		expect(lines).toContainEqual({
			level: 'warn',
			message:
				'The Stripe catalog differs from the code: apply it with applyStripeCatalog.',
			details: {
				changes: [
					'create the product pro: "Pro"',
					'create the product team: "Team"',
					'create the product gemPack: "500 gems"',
					'create the price pro.monthly: 9.90 EUR every month',
					'create the price pro.yearly: 99.00 EUR every year',
					'create the price team.monthly: 29.00 EUR every month',
					'create the price gemPack: 4.90 EUR once',
					'create the customer portal configuration',
				],
			},
		})
	})

	it('opens the portal on Stripe’s default, reading the catalog once', async () => {
		const reads = vi.spyOn(gatewayOf(fake.secret), 'readCatalog')
		const ada = await User.create({ data: { email: 'ada@example.com' } }, M)
		await stripe.portal({ payer: ada })
		await stripe.portal({ payer: ada })
		expect(fake.portalSessions).toMatchObject([
			{ configuration: null },
			{ configuration: null },
		])
		expect(reads).toHaveBeenCalledTimes(1)
	})
})

describe('without keys', () => {
	const { app, lines } = billingApp({ keys: undefined })
	const test = billingTest(app)

	it('starts, and every payment is unavailable', async () => {
		const ada = await signUp()
		await expect(
			stripe.checkout({ payer: ada, product: team, ...urls }),
		).rejects.toMatchObject({ code: 'PAYMENT_UNAVAILABLE' })
		await expect(stripe.portal({ payer: ada })).rejects.toMatchObject({
			code: 'PAYMENT_UNAVAILABLE',
		})
		const payload = thinEvent({
			type: 'customer.updated',
			object: { id: 'cus_1', type: 'customer' },
		})
		const response = await postEvent(test.url, payload, { secret: 'whsec_x' })
		expect(response.status).toBe(503)
		expect(await response.json()).toMatchObject({ code: 'PAYMENT_UNAVAILABLE' })
		// The hourly reconciliation has nothing to do.
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(Date.now() + 60 * 60 * 1000)
		await runJobs()
		vi.useRealTimers()
		expect(lines.filter(({ level }) => level === 'error')).toStrictEqual([])
	})
})

describe('one subscription per payer', () => {
	beforeEach(() => {
		vi.stubEnv('NODE_ENV', 'development')
	})
	const { app, fake, lines } = billingApp({
		oneSubscription: true,
		webhookPath: '/stripe/events',
	})
	const test = billingTest(app)

	it('refuses a second subscription, not a gem pack', async () => {
		const ada = await signUp()
		const url = await stripe.checkout({ payer: ada, product: team, ...urls })
		fake.pay(url)
		await fake.deliver(test.url, '/stripe/events')
		await runJobs()
		expect(await Subscription.count({}, M)).toBe(1)
		await expect(
			stripe.checkout({ payer: ada, product: pro, price: 'monthly', ...urls }),
		).rejects.toMatchObject({ code: 'ALREADY_SUBSCRIBED' })
		await stripe.checkout({ payer: ada, product: gemPack, ...urls })
	})

	it('ends a second subscription at once, and refunds it', async () => {
		const ada = await signUp()
		const url = await stripe.checkout({ payer: ada, product: team, ...urls })
		const first = fake.pay(url)
		await fake.deliver(test.url, '/stripe/events')
		await runJobs()
		// A second one, made at Stripe outside the plugin.
		const held = fake.subscriptions.get(first)
		if (held === undefined) throw new Error('No subscription.')
		// Begun the same second, with an id that sorts first: the order
		// Stripe lists them in decides which one stays (#385).
		const second = 'sub_0'
		fake.subscriptions.set(second, { ...held, id: second })
		fake.update(second, {})
		await fake.deliver(test.url, '/stripe/events')
		await runJobs()
		expect(fake.subscriptions.get(first)?.status).toBe('active')
		expect(fake.subscriptions.get(second)?.status).toBe('canceled')
		expect([...fake.subscriptionRefunds]).toStrictEqual([second])
		expect(lines).toContainEqual(
			expect.objectContaining({
				level: 'error',
				message: 'A payer’s second subscription was canceled and refunded.',
			}),
		)
		await fake.deliver(test.url, '/stripe/events')
		await runJobs()
		const rows = await Subscription.findMany({}, M)
		expect(rows.map(({ status }) => status).toSorted()).toStrictEqual([
			'active',
			'canceled',
		])
		// A sync that read it live before its cancellation landed: the run
		// finds nothing left to do, and reports no second refund (#386).
		await duplicateJob.enqueue({ subscription: second })
		await runJobs()
		const errors = () =>
			lines
				.filter(({ level }) => level === 'error')
				.map(({ message }) => message)
		const reported = 'A payer’s second subscription was canceled and refunded.'
		expect(errors()).toStrictEqual([reported])
		// A run that canceled one and stopped before its refund: the next
		// refunds it, and reports it.
		const third = 'sub_1'
		fake.subscriptions.set(third, { ...held, id: third, status: 'canceled' })
		await duplicateJob.enqueue({ subscription: third })
		await runJobs()
		expect(errors()).toStrictEqual([reported, reported])
	})
})
