---
'@ultimabase/revenuecat': minor
---

`@ultimabase/revenuecat` tracks purchases made in the App Store, Google Play and Web Billing through
RevenueCat: a catalog in code names each price's store product ids, and RevenueCat's webhook keeps
the application's subscriptions, purchases, credit balances and their history in step, in the
currency each payer paid. `revenueCat.portal`, `cancelAtPeriodEnd`, `sync`, `grant`, `spend`,
`grantEntitlement`, `revokeEntitlement` and `catalog` carry Stripe's names. A refund the App Store
reverses gives its credits back. With `@ultimabase/stripe`, a payer keeps one balance.
`@ultimabase/revenuecat/testing` fakes a project, where a test buys, renews, cancels, refunds and
expires in a line each, and `@ultimabase/revenuecat/sandbox` runs an
application's tests against a RevenueCat sandbox.
