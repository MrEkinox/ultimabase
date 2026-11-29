---
'@ultimabase/stripe': minor
---

A write about a payer locks its `StripeCustomer` row with a locked read (D-418) rather than writing
`lockedAt`, and the field goes (D-419). On PostgreSQL, create a migration, which drops the column:
`npx ultimabase migrate create stripe_read_lock`. With a rolling deploy, the older instances' writes
about a payer fail once it runs, until they stop: to avoid it, delete the `drop column` from the file,
the column stays, read by nothing, and a migration of your own SQL drops it later.
