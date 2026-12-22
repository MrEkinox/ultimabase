---
'ultimabase': patch
'@ultimabase/realtime': patch
---

A database lost while live results are computed no longer stops the server. A shared read that failed before another one it was awaited with left an unhandled rejection, which ends a Node process.
