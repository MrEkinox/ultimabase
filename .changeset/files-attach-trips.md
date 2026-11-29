---
'@ultimabase/files': patch
---

A write that sets a file field reads the files with their variants in one round trip, and attaches them in one more: a `create` with a file sends 7 statements instead of 9 on PostgreSQL, 23 % faster.
