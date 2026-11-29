---
'ultimabase': patch
---

An `after*` hook that changes its record's list, json or date value in place no longer changes the
row its write returns, and a change the caller makes to that row inside `transaction()` no longer
reaches the `*Commit` hook (D-429). A hook whose row another write in the same transaction changed
while its own write was answered now reads it again.
