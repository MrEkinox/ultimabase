---
'@ultimabase/postgres': patch
'@ultimabase/testing': patch
---

A filter on an `f.sum` or an `f.avg` field, and a `having` on `_sum` or `_avg`, compares the number
a read shows: a fraction on a sum of integers no longer fails, and an average equals the one read.

An `in` or a `notIn` with `mode: 'insensitive'` lowers each row once, whatever the list's length:
200 names over 20,000 rows take 20 ms instead of 5.7 s.
