---
'ultimabase': minor
---

An `upsert` whose `update` is empty writes nothing to the row it finds, and returns it as it is: `updatedAt` keeps its value, no update hook runs and no live query runs again. Before, `update: {}` rewrote the row. The model's update rule still applies. An application that used `update: {}` to run a hook or to move `updatedAt` writes a field instead.
