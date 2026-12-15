---
'@ultimabase/password': minor
---

`password({ readEmail })` lets the callers a `CallerRule` allows read every user's `email` and `passwordSetAt`, and filter and sort on them, as a back office that finds a user by email (D-447): `password({ readEmail: isStaff })`. The user and Master read their own as before. In the registered user model, declare the rule apart with the type `CallerRule`: written inline, it reads the model's own type while TypeScript infers it.
