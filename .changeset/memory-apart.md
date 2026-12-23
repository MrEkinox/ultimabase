---
'ultimabase': patch
---

`files.upload` and `files.copy` inside a `transaction` that has already sent a query no longer wait for ever on `memory()`.
