# @ultimabase/stripe

Stripe for UltimaBase. The application declares what it sells in code, subscriptions, products paid once and the credits they give, and its deploy script brings the Stripe account and its customer portal to that catalog, printing the plan first. `stripePlugin` sells it on Stripe's Checkout and customer portal, and Stripe's events keep the application's subscriptions, purchases, credit balances and their history in step; an hourly job reads Stripe's events to catch one the webhook missed, and a daily job logs a balance that is not the sum of its history or a payment left with no purchase. `stripe.grant` gives credits without a payment and `stripe.spend` spends them.

```bash
npm i @ultimabase/stripe stripe
```

A product declared in code, with its prices and the credits each period gives:

<!-- examples/stripe/src/catalog.ts#catalog -->

```ts
import { defineCredit, defineProduct } from '@ultimabase/stripe'

export const blueGems = defineCredit({ key: 'blueGems' })

export const pro = defineProduct({
	key: 'pro',
	name: 'Pro',
	taxCode: 'txcd_10103000', // Stripe Tax's software as a service
	prices: {
		// Each paid period gives its gems: a trial gives none.
		monthly: { amount: 9_90, every: 'month', gives: [blueGems(100)] },
		quarterly: {
			amount: 27_00,
			every: 'month',
			everyCount: 3,
			gives: [blueGems(300)],
		},
		yearly: {
			amount: 99_00,
			every: 'year',
			trialDays: 14, // free, for a payer who never subscribed
			gives: [blueGems(1_200)],
		},
	},
})
```

Documentation: [Stripe](https://ultimabase.dev/docs/stripe). The full example, with its tests: [`examples/stripe`](https://github.com/MrEkinox/ultimabase/tree/main/examples/stripe).
