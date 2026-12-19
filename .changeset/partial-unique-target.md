---
'ultimabase': minor
---

A partial unique index whose `where` holds no `{ not }` is a target on the server (D-454): `findUnique`, `update`, `delete`, `upsert`, `connect`, `connectOrCreate` and a cursor take its fields and its filter's values, flat, as `{ author: authorId, status: 'open' }`. The create of an `upsert` or a `connectOrCreate` that targets one takes the filter's values for the fields it leaves out, and refuses another value with `INVALID_QUERY`; a create that races another runs once more, as for any unique index (D-417). GraphQL and REST do not take such a target yet.
