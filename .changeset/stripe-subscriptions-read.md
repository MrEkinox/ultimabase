---
'@ultimabase/stripe': patch
---

A Checkout of a catalog with one subscription per payer, and `stripe.cancelAtPeriodEnd`, read only
the payer's subscriptions at Stripe, not its payments of the last 400 days: a payer with many
payments costs Stripe as many fewer calls.
