---
'ultimabase': minor
---

A read in server code locks the rows it finds until its transaction ends with `lock: 'update'`, on
`findMany`, `findFirst`, `findUnique` and their `OrThrow` (D-418). A hook that reads another row then
reads it as committed: a board's write that locks its pieces waits for a piece that moves meanwhile.
The read throws outside a transaction, where nothing would hold the lock; REST and GraphQL take no
`lock`.
