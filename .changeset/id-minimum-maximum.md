---
'@ultimabase/postgres': patch
---

`_min: { id: true }` and `_max: { id: true }` in an aggregate, and `f.min` or
`f.max` of `id`, read on PostgreSQL, which failed with "function max(uuid)
does not exist". They give the id `memory()` gives.
