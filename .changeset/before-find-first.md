---
'ultimabase': patch
---

A query on a model with a `beforeFind` hook, such as one that uses `acl()`, is
planned once instead of twice: on `memory()`, a read by id takes about 10 %
less time, and one with 20 conditions 35 to 40 % less.
