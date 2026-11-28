---
'ultimabase': patch
---

Security fix: a rule's or a `beforeFind` hook's `where(...)` throws on a key set to `undefined`, such
as a shared filter an import cycle leaves unloaded, rather than match every row (D-413). It refuses
what was accepted before, in a patch version (D-397): a condition a rule may skip is left out of the
filter, as `where({ ...(team === undefined ? {} : { team }) })`.
