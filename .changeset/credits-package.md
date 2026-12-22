---
'@ultimabase/credits': minor
---

`@ultimabase/credits` keeps credits without a payment plugin: `creditsPlugin()`, `defineCredit`,
`defineBalance`, `defineCreditHistory`, `credits.grant` and `credits.spend`, with the rules of
Stripe's credits. A Stripe application keeps importing them from `@ultimabase/stripe`, unchanged.
A payment plugin gives back what a refund took when its store reverses the refund, as a `restored`
move. Two unique indexes on the history's `payment` and `credit` hold that a payment gives each
credit once.
