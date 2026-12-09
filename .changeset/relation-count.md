---
'ultimabase': minor
'@ultimabase/postgres': minor
'@ultimabase/graphql': minor
'@ultimabase/rest': minor
'@ultimabase/realtime': minor
'@ultimabase/testing': minor
---

`f.count(() => Report, { from: 'reports' })` reads how many rows a view keeps, as the caller reads them (D-438). Without a filter in `.with({ relations })` it counts the rows its `many` reads, that `many`'s own filter included (D-441); with one, the rows the filter keeps. An `f.exists` takes no filter either, now, and reads then whether its `many` has a row; a `many` or `one` view still stops startup without one. `distinct: ['reporter']` counts the different values of those fields instead. A read gets an integer, never `null`; `where` takes it with the number operators and `orderBy` sorts by it, so a list can filter and sort on "3 reporters or more" without a column that hooks keep in sync. An exists now sorts too, `false` first.

GraphQL serves it as `Int!` with `IntFilter` and `SortOrder`, and sorts an exists with `SortOrder`; REST takes it in `select`, `include`, `where` and `orderBy`, and OpenAPI types it `integer`. A live query sends the row again when its count changes.

The adapter contract gains the count of a relation in a `where` and an `orderBy`, with its `distinct` keys; the conformance suite of `@ultimabase/testing` covers it.
