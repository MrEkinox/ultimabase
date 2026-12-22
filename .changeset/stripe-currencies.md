---
'@ultimabase/stripe': minor
---

A catalog sells in several currencies: an `amount` is a number, in the default `currency` as before,
or an object with one amount per currency, `{ eur: 9_90, gbp: 8_90 }`. Stripe shows each payer their
local currency; `stripe.checkout` takes a `currency` to choose it, and `stripeCatalog(currency: "gbp")`
and `stripe.catalog('gbp')` give the amounts in it. Subscriptions and purchases have a new field,
`currency`, the one their `amount` is in. In tests, `account.pay(url, { currency: 'gbp' })` pays as a
payer Stripe shows pounds to.

The new field needs a migration in every application with `defineSubscription` or `definePurchase`:
run `ultimabase migrate create`. A row written before holds `null`, the default currency, until its
payer's next sync. A model that already declares its own `currency` keeps it.

A currency added to a price by hand in Stripe's Dashboard and absent from the catalog counts as
removed: the next `applyStripeCatalog` replaces that price, and its subscribers keep the old one.
