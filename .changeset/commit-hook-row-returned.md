---
'ultimabase': patch
'@ultimabase/testing': patch
---

A create or an update whose model has only a `*Commit` hook gives the hook the row the write
returns, when the caller reads the whole row (D-423): one statement fewer for each run a job
enqueues. The round-trip contract expects one trip fewer for it.
