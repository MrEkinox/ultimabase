---
'@ultimabase/stripe': patch
---

With `oneSubscription`, a payer's second subscription is the one ended, even
when both began the same second, as on a frozen test clock: the first one
stays (#385). A duplicate run that finds the subscription already ended and
refunded now logs an info line instead of a second error, and Stripe's replay
of an earlier refund no longer counts as a new one (#386).
