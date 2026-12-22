---
'@ultimabase/stripe': patch
---

Fixes to subscriptions, refunds and credits:

- A payer whose customer was deleted at Stripe, and who opens a checkout, no longer keeps an active
  subscription row: it ends as `canceled`.
- `stripe.cancelAtPeriodEnd` ends a subscription at its period's end when it was to end later.
- The refund of a purchase whose product left the catalog marks the purchase as refunded and takes
  its credits back.
- Two syncs of one refund take its credits back once.
- Grants and spends of several credits at once no longer deadlock.
- A customer whose trial ended is no longer read again every hour.
- Deleting a payer no longer enqueues one job per move of its credit history.
