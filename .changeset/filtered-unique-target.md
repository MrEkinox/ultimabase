---
'ultimabase': minor
'@ultimabase/rest': patch
---

`findUnique`, `update` and `delete`, and a nested `update` or `delete` of a `many` relation, take filters next to their unique target (D-437). The row must also match them, or it is not found: `findUnique` returns `null`, a write throws `NOT_FOUND`. The check holds under concurrent writes, so `update({ where: { id, status: 'pending' }, data: { status: 'accepted' } })` succeeds once.

`upsert`, `connectOrCreate`, `cursor` and the transports still take the target alone; REST now refuses a nested `update` or `delete` whose `where` names more than one unique set, as GraphQL does.
