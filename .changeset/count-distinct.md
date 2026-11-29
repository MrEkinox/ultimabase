---
'ultimabase': minor
'@ultimabase/postgres': minor
'@ultimabase/testing': minor
---

`Model.count({ where, distinct })` counts the rows `findMany` keeps with the same `distinct`: the
different values of its fields, a row with no value as one (D-421). The read rule and `beforeFind`
select the rows first, and a field with a read rule is refused to a caller other than Master. The
adapter contract's `CountRead` takes `distinct`; postgres counts a `select distinct`, and the
contract suite checks it.
