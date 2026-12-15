---
'ultimabase': minor
'@ultimabase/postgres': minor
'@ultimabase/testing': minor
---

`groupBy` takes `truncate`: a `date` or a `dateTime` of `by` groups by its day, week (from Monday), month, quarter or year, and a `dateTime` by its hour too; a group's key is the start of its unit, a `'YYYY-MM-DD'` string for a date and a `Date` for an instant (D-448). A `dateTime` needs `timeZone`, an IANA name such as `Europe/Paris` (PostgreSQL reads an old name `Intl` gives, as `Asia/Calcutta`, by its current one, and refuses a name it does not know with `INVALID_QUERY`, D-452), and a day a clock change skips or repeats starts as PostgreSQL's `date_trunc` says, in `memory()` too: `Model.groupBy({ by: ['createdAt'], truncate: { createdAt: 'day' }, timeZone: 'Europe/Paris', _count: true })`.

`aggregate` and `groupBy` take `_first` and `_last`: a field's value on the first and the last row in `orderWithin`'s order, one field with its `nulls`, ties broken by `id`, `null` included (D-449). `orderBy` and `having` take them as they take `_min`; a field with a read rule stays Master's.

The adapter contract gains `truncate` on a group key and the `first` and `last` operations with their `within` order; the conformance suite of `@ultimabase/testing` covers them, clock changes included.
