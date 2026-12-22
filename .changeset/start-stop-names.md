---
'ultimabase': patch
---

- `ultimabase migrate create` always names its file after the last one: two files written in the same second, or on a machine whose clock is behind, no longer sort in the wrong order.
- `app.start()` called while `app.stop()` still closes the database is refused, instead of starting an application whose database closes under it.
- A start that fails says why, even when the database then fails to stop: that second failure is logged.
- `ultimabase dev` run by a program no longer crashes when a start is killed as it reports.
- An application with many models and plugins starts faster: what plugins read of a model is built once for all of them.
