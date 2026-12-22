---
'ultimabase': patch
---

`createMany` and `updateMany` of up to 1000 rows give their `after*` hooks the
rows the write returned, and no longer read them again: a `createMany` of 100
rows with an `afterCreate` hook makes one statement instead of eight.
