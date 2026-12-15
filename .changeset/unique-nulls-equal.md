---
'ultimabase': minor
'@ultimabase/postgres': minor
'@ultimabase/testing': minor
---

An index of `defineModel` takes `nulls: 'equal'`: a unique index then compares missing values too, so two rows that both lack a value clash, as PostgreSQL's `nulls not distinct` does (D-450). It needs `unique: true` and no `contains`, takes `where` and `mode: 'insensitive'`, and anything else is a type error and refused at start: `indexes: [{ fields: ['page', 'source', 'campaign'], unique: true, nulls: 'equal' }]`.

`postgres()` creates the key with `nulls not distinct`; setting or removing the option drops the key and creates it again, and the migration fails while two rows share its values, missing ones included. `memory()` refuses the same rows, and the conformance suite of `@ultimabase/testing` covers them.
