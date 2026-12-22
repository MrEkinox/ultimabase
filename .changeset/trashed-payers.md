---
'@ultimabase/stripe': patch
---

A payer in the trash of soft delete keeps its Stripe customer and its
subscription. The hourly job took it for a deleted payer, canceled its
subscription and deleted its customer, which `restore` could not bring back.
Its subscription is still billed while it is in the trash: call
`stripe.cancelAtPeriodEnd` before the delete to end it. What changed at Stripe
meanwhile is synced within the hour of its return.
