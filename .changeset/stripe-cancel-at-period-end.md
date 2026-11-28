---
'@ultimabase/stripe': minor
---

`stripe.cancelAtPeriodEnd(payer, { subscription? })` ends a payer's live subscriptions, or the one
named, at the end of the period they paid, with no refund, as a ban does (D-415). The rows say when
they end at once; a subscription already ending keeps its date, and a payer with none changes
nothing.
