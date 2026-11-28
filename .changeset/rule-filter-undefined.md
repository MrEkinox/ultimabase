---
'ultimabase': minor
---

A rule's or a `beforeFind` hook's `where(...)` throws on a key set to `undefined`, such as a shared
filter an import cycle leaves unloaded, rather than match every row (D-413). A condition a rule may
skip is left out of the filter.
