---
'ultimabase': patch
---

A sync that refuses to lose data, from `dev` or `sync`, now names the migration of `migrations/` that already holds the change, and offers only `sync --force`, instead of asking for a migration already written (D-446).
