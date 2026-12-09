---
'ultimabase': minor
'@ultimabase/postgres': minor
'@ultimabase/graphql': minor
'@ultimabase/rest': minor
'@ultimabase/realtime': minor
'@ultimabase/testing': minor
---

`f.sum`, `f.avg`, `f.min` and `f.max` read an aggregate of a field of the rows a view keeps, as the caller reads them (D-440): `f.sum(() => Volume, { from: 'volumes', field: 'pages' })`. The field is one `Model.aggregate` takes: a number or a decimal for a sum and an average, also a string, an enum, a date, `id`, `createdAt` or `updatedAt` for a minimum and a maximum; a field with a read rule stops startup. Without a filter of its own, it reads the rows its `many` reads, that `many`'s filter included (D-441). A read gets the value, `null` with no row; `where` takes it with its type's operators and `orderBy` sorts by it, so a total no longer needs a column that hooks keep in sync.

`f.count` and the aggregates take `readRule: false`, as `f.exists` does: they then count or aggregate the rows the target's read rule hides from the caller too, while `beforeFind` still applies.

GraphQL serves an aggregate with its value's type, nullable, and that type's filter; REST takes it in `select`, `include`, `where` and `orderBy`, and OpenAPI types it. A live query sends the row again when its aggregate changes.

The adapter contract gains an aggregate of a relation in a read, a `where` and an `orderBy`; the conformance suite of `@ultimabase/testing` covers it.
