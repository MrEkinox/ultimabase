---
'@ultimabase/stripe': patch
---

Stripe's balance and history models are the shared ledger of `@ultimabase/credits`, which it now
depends on: the same fields, tables and calls. A balance or history model whose access opens a
write is refused as `X: only grant, spend and the payment plugins write it, …`.
