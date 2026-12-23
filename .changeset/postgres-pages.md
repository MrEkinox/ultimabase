---
'@ultimabase/postgres': patch
'@ultimabase/testing': patch
---

A page sorted on a field no index serves builds the JSON of its own rows only:
20 posts out of 100,000 by title take 41 ms instead of 447. On a float field,
`multiply` and `divide` give 0 when the result is too small to hold, as
`memory()` does, instead of failing with `VALIDATION_FAILED`.
