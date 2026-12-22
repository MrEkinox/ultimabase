# RevenueCat

A catalog of store product ids declared in code (`defineProduct`,
`defineCredit`), checked against the RevenueCat project by the deploy
script (`checkRevenueCatCatalog`), and kept in step by `revenueCatPlugin`:
the webhook, the sync after a purchase, ending a subscription, promotional
entitlements and credits.

- `src/catalog.ts`: a subscription with two prices, gems paid once, and a
  lifetime access.
- `src/revenuecat.ts`: the project's id and the products it sells.
- `src/deploy.ts`: the deploy script.
- `src/models.ts`: the users and the four billing models.
- `src/app.ts`: the application, with `revenueCatPlugin`.
- `src/shop.ts`: the sync, the store's page, ending a subscription, a gift
  of `premium`, gems given and spent, and the account page.
- `src/app.test.ts`: all of it on a RevenueCat project in memory.
- `src/app.revenuecat.test.ts`: the same against a RevenueCat sandbox.

`REVENUECAT_SECRET_KEY=sk_… yarn deploy` checks the project's catalog;
`REVENUECAT_SECRET_KEY=sk_… REVENUECAT_WEBHOOK_SECRET=… yarn start` serves
the application; `yarn vitest examples/revenuecat` runs its tests.
