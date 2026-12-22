---
'@ultimabase/stripe': patch
---

An invoice first read after the period it paid has ended gives no credits, as
before, and now logs an error with the invoice, the customer and the payer
(D-504), so that the application can grant them.
