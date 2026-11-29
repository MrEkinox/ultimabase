---
'ultimabase': patch
'@ultimabase/testing': patch
---

A row read in a transaction is read again only after a write that may change it: one to its
model, to a model its keys follow, or an own statement (D-426). An `after*` hook that writes
another model, as one that enqueues a job or attaches a file, keeps its row: one statement fewer
for each, and a `createMany` with such a hook reads its rows a few at a time again. A create or
an update whose hooks left its row gives the caller the row the write returned. The round-trip
contract expects one trip fewer for a create with an `afterCreate` hook.
