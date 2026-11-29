---
'ultimabase': patch
'@ultimabase/testing': patch
---

A create or an update of one row with an `after*` hook gets the row for the hook from the write
itself, one statement fewer (D-423). The round-trip contract expects one trip fewer for it.
