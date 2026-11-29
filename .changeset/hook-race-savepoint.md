---
'ultimabase': patch
---

A hook's `upsert` or `connectOrCreate` that loses a create race no longer undoes the write that
ran the hook: it rolls back to a savepoint and runs once more (D-428). Before, a `create` whose
`afterCreate` upserted a row that another request created meanwhile returned a row that was never
stored.
