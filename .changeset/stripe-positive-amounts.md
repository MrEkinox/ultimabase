---
'@ultimabase/stripe': patch
---

`stripe.grant` and `stripe.spend` refuse an amount that is not a positive integer with a
`TypeError`, as `defineCredit` already did: a raw `{ credit, amount: -500 }` spent added 500.
