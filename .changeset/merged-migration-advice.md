---
'ultimabase': patch
---

`migrate deploy` and `migrate status`, when a clean merge left a branch's pending migration before the base branch's newest one, no longer advise `migrate create`, which wrote an empty migration and kept the history out of order. They say what the conflict-marker message says: `migrations/schema.json holds the models, and <file> was written for others: a merge left your pending migration before it. Take the base branch's schema.json, delete your pending migration, then run npx ultimabase migrate create <name> again.`
