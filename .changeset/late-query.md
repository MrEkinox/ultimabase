---
'ultimabase': patch
---

A query that a hook or a `transaction` callback starts without awaiting it, and that runs once the write has ended, is refused with an error that says so. After a write of one statement it used to open a transaction that nobody ended: its row was lost although the call resolved, and its PostgreSQL connection was never freed.
