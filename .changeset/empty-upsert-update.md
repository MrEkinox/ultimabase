---
'ultimabase': minor
---

An update that changes nothing writes nothing. With an empty `data`, or one whose every value is `undefined`, `update`, `updateMany`, `updateManyAndReturn`, the `update` of an `upsert` and a nested `update` return the row as it is: `updatedAt` keeps its value, no update hook runs and no live query runs again. Before, the row was written again. The update rule still applies, and a missing row is still `NOT_FOUND`. An application that sent an empty `data` to run a hook or to move `updatedAt` writes a field instead.
