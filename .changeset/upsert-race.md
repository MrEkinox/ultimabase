---
'ultimabase': minor
'@ultimabase/postgres': minor
---

Two concurrent `upsert` of one row no longer fail with `UNIQUE_VIOLATION` (D-417): the second's
create is undone and the upsert runs once more, so it updates the row the first created. A
`connectOrCreate` connects it the same way. Adapters may implement the optional
`Transaction.savepoint`; the PostgreSQL and memory adapters do.
