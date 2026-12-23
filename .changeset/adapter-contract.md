---
'@ultimabase/testing': patch
---

`testAdapter` checks more of what an adapter must do: pages and cursors inside
an included relation, a cursor whose row is gone or left out by the filter,
the join rows `empty()` removes, the links the change feed reports, and an
`upsert` that raced inside a transaction, when the adapter has `savepoint`. An
adapter that got one of them wrong passed the suite.
