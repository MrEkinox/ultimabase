---
'ultimabase': minor
---

`npx ultimabase migrate check` says, without a database, whether the migrations lead to the models. It exits 1 with the refusal `migrate deploy` would print. A pull request's checks can run it to catch a merge that left a pending migration before the base branch's, or models changed without a migration (D-445).
