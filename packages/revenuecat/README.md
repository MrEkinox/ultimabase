# @ultimabase/revenuecat

RevenueCat for UltimaBase: purchases in the App Store, Google Play and Web Billing. The application names in code the products it created in the stores, subscriptions with their prices and products paid once, and the credits they give; its deploy script checks that catalog against the RevenueCat project. `revenueCatPlugin` keeps the application's subscriptions, purchases, credit balances and their history in step with RevenueCat's events, with amounts in the currency the payer paid; an hourly job syncs a payer whose period ended, and a daily job logs a product the catalog misses or a balance that is not the sum of its history. `revenueCat.grant` gives credits without a payment, `revenueCat.spend` spends them, and `revenueCat.grantEntitlement` gives an access until a date.

```bash
npm i @ultimabase/revenuecat
```

A subscription declared in code, with the stores' product ids of each price and the credits each period gives:

<!-- examples/revenuecat/src/catalog.ts#catalog -->

```ts
import { defineCredit, defineProduct } from '@ultimabase/revenuecat'

export const gems = defineCredit({ key: 'gems' })

export const pro = defineProduct({
	key: 'pro',
	prices: {
		// The month's price changed: new payers buy `pro_month_v2`, and those
		// who subscribed before keep `pro_month`. Each paid month gives its
		// gems; a trial gives none.
		monthly: { ids: ['pro_month', 'pro_month_v2'], gives: [gems(100)] },
		yearly: { ids: ['pro_year'] },
	},
})
```

Documentation: [RevenueCat](https://ultimabase.dev/docs/revenuecat). The full example, with its tests: [`examples/revenuecat`](https://github.com/MrEkinox/ultimabase/tree/main/examples/revenuecat).
