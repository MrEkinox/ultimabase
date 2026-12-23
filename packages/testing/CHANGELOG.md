# @ultimabase/testing

## 1.4.0

### Patch Changes

- 684ab38: `testAdapter` checks more of what an adapter must do: pages and cursors inside
  an included relation, a cursor whose row is gone or left out by the filter,
  the join rows `empty()` removes, the links the change feed reports, and an
  `upsert` that raced inside a transaction, when the adapter has `savepoint`. An
  adapter that got one of them wrong passed the suite.
- 684ab38: A filter on an `f.sum` or an `f.avg` field, and a `having` on `_sum` or `_avg`, compares the number
  a read shows: a fraction on a sum of integers no longer fails, and an average equals the one read.

  An `in` or a `notIn` with `mode: 'insensitive'` lowers each row once, whatever the list's length:
  200 names over 20,000 rows take 20 ms instead of 5.7 s.

- 684ab38: A page sorted on a field no index serves builds the JSON of its own rows only:
  20 posts out of 100,000 by title take 41 ms instead of 447. On a float field,
  `multiply` and `divide` give 0 when the result is too small to hold, as
  `memory()` does, instead of failing with `VALIDATION_FAILED`.
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [b9faac6]
- Updated dependencies [684ab38]
- Updated dependencies [1254d36]
- Updated dependencies [1254d36]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [00feecd]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [f224c8e]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [cfcf057]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
  - ultimabase@1.4.0

## 1.3.0

### Minor Changes

- 6927cb2: `f.sum`, `f.avg`, `f.min` and `f.max` read an aggregate of a field of the rows a view keeps, as the caller reads them (D-440): `f.sum(() => Volume, { from: 'volumes', field: 'pages' })`. The field is one `Model.aggregate` takes: a number or a decimal for a sum and an average, also a string, an enum, a date, `id`, `createdAt` or `updatedAt` for a minimum and a maximum; a field with a read rule stops startup. Without a filter of its own, it reads the rows its `many` reads, that `many`'s filter included (D-441). A read gets the value, `null` with no row; `where` takes it with its type's operators and `orderBy` sorts by it, so a total no longer needs a column that hooks keep in sync.

  `f.count` and the aggregates take `readRule: false`, as `f.exists` does: they then count or aggregate the rows the target's read rule hides from the caller too, while `beforeFind` still applies.

  GraphQL serves an aggregate with its value's type, nullable, and that type's filter; REST takes it in `select`, `include`, `where` and `orderBy`, and OpenAPI types it. A live query sends the row again when its aggregate changes.

  The adapter contract gains an aggregate of a relation in a read, a `where` and an `orderBy`; the conformance suite of `@ultimabase/testing` covers it.

- 581f209: `groupBy` takes `truncate`: a `date` or a `dateTime` of `by` groups by its day, week (from Monday), month, quarter or year, and a `dateTime` by its hour too; a group's key is the start of its unit, a `'YYYY-MM-DD'` string for a date and a `Date` for an instant (D-448). A `dateTime` needs `timeZone`, an IANA name such as `Europe/Paris` (PostgreSQL reads an old name `Intl` gives, as `Asia/Calcutta`, by its current one, and refuses a name it does not know with `INVALID_QUERY`, D-452), and a day a clock change skips or repeats starts as PostgreSQL's `date_trunc` says, in `memory()` too: `Model.groupBy({ by: ['createdAt'], truncate: { createdAt: 'day' }, timeZone: 'Europe/Paris', _count: true })`.

  `aggregate` and `groupBy` take `_first` and `_last`: a field's value on the first and the last row in `orderWithin`'s order, one field with its `nulls`, ties broken by `id`, `null` included (D-449). `orderBy` and `having` take them as they take `_min`; a field with a read rule stays Master's.

  The adapter contract gains `truncate` on a group key and the `first` and `last` operations with their `within` order; the conformance suite of `@ultimabase/testing` covers them, clock changes included.

- 527f6a2: `f.count(() => Report, { from: 'reports' })` reads how many rows a view keeps, as the caller reads them (D-438). Without a filter in `.with({ relations })` it counts the rows its `many` reads, that `many`'s own filter included (D-441); with one, the rows the filter keeps. An `f.exists` takes no filter either, now, and reads then whether its `many` has a row; a `many` or `one` view still stops startup without one. `distinct: ['reporter']` counts the different values of those fields instead. A read gets an integer, never `null`; `where` takes it with the number operators and `orderBy` sorts by it, so a list can filter and sort on "3 reporters or more" without a column that hooks keep in sync. An exists now sorts too, `false` first.

  GraphQL serves it as `Int!` with `IntFilter` and `SortOrder`, and sorts an exists with `SortOrder`; REST takes it in `select`, `include`, `where` and `orderBy`, and OpenAPI types it `integer`. A live query sends the row again when its count changes.

  The adapter contract gains the count of a relation in a `where` and an `orderBy`, with its `distinct` keys; the conformance suite of `@ultimabase/testing` covers it.

- 581f209: An index of `defineModel` takes `nulls: 'equal'`: a unique index then compares missing values too, so two rows that both lack a value clash, as PostgreSQL's `nulls not distinct` does (D-450). It needs `unique: true` and no `contains`, takes `where` and `mode: 'insensitive'`, and anything else is a type error and refused at start: `indexes: [{ fields: ['page', 'source', 'campaign'], unique: true, nulls: 'equal' }]`.

  `postgres()` creates the key with `nulls not distinct`; setting or removing the option drops the key and creates it again, and the migration fails while two rows share its values, missing ones included. `memory()` refuses the same rows, and the conformance suite of `@ultimabase/testing` covers them.

### Patch Changes

- Updated dependencies [6927cb2]
- Updated dependencies [581f209]
- Updated dependencies [581f209]
- Updated dependencies [9331864]
- Updated dependencies [581f209]
- Updated dependencies [472467d]
- Updated dependencies [aad3eeb]
- Updated dependencies [472467d]
- Updated dependencies [581f209]
- Updated dependencies [527f6a2]
- Updated dependencies [581f209]
- Updated dependencies [581f209]
- Updated dependencies [581f209]
- Updated dependencies [472467d]
  - ultimabase@1.3.0

## 1.2.0

### Patch Changes

- e725655: The npm page shows an example of the package, checked against the repository's examples, and npm lists its keywords. The `ultimabase` page shows the repository's README.
- Updated dependencies [e725655]
  - ultimabase@1.2.0

## 1.1.0

### Minor Changes

- a3cccfd: `Model.count({ where, distinct })` counts the rows `findMany` keeps with the same `distinct`: the
  different values of its fields, a row with no value as one (D-421). The read rule and `beforeFind`
  select the rows first, and a field with a read rule is refused to a caller other than Master. The
  adapter contract's `CountRead` takes `distinct`; postgres counts a `select distinct`, and the
  contract suite checks it.

### Patch Changes

- cdf3467: A create or an update whose model has only a `*Commit` hook gives the hook the row the write
  returns, when the caller reads the whole row (D-423): one statement fewer for each run a job
  enqueues. The round-trip contract expects one trip fewer for it.
- 3a9949f: A create or an update of one row with an `after*` hook gets the row for the hook from the write
  itself, one statement fewer (D-423). The round-trip contract expects one trip fewer for it.
- cbd484c: A row read in a transaction is read again only after a write that may change it: one to its
  model, to a model its keys follow, or an own statement (D-426). An `after*` hook that writes
  another model, as one that enqueues a job or attaches a file, keeps its row: one statement fewer
  for each, and a `createMany` with such a hook reads its rows a few at a time again. A create or
  an update whose hooks left its row gives the caller the row the write returned. The round-trip
  contract expects one trip fewer for a create with an `afterCreate` hook.
- Updated dependencies [cdf3467]
- Updated dependencies [a3cccfd]
- Updated dependencies [251d2bd]
- Updated dependencies [251d2bd]
- Updated dependencies [3a9949f]
- Updated dependencies [3351dff]
- Updated dependencies [cbd484c]
- Updated dependencies [44fd95d]
- Updated dependencies [cdf3467]
- Updated dependencies [6d4666a]
- Updated dependencies [7e2d7d3]
- Updated dependencies [251d2bd]
- Updated dependencies [782d6e6]
  - ultimabase@1.1.0

## 1.0.0

### Patch Changes

- 4b2278d: The adapter contract checks that a database without migrations holds no row after a restart, as `testApplication` relies on.
- Updated dependencies [20aec1b]
- Updated dependencies [b2aa312]
- Updated dependencies [94145f9]
- Updated dependencies [8f82820]
- Updated dependencies [1b9515a]
- Updated dependencies [4b2278d]
- Updated dependencies [51f8f04]
- Updated dependencies [3099475]
- Updated dependencies [fd85be5]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [1520a09]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
  - ultimabase@1.0.0

## 0.7.0

### Patch Changes

- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
  - ultimabase@0.7.0

## 0.6.0

### Patch Changes

- a479bca: A nested `update`, `delete` or `connectOrCreate` on a list reads the rows its items name at once, where it read them one by one: 500 items take a third less time, and a `connectOrCreate` less than half. A unique index now types as the target of a nested write and of an include's `cursor`, as at the root.
- Updated dependencies [e97378e]
- Updated dependencies [778bbbc]
- Updated dependencies [2bccedd]
- Updated dependencies [f808da8]
- Updated dependencies [7c20553]
- Updated dependencies [2f1baf1]
- Updated dependencies [945b1b3]
- Updated dependencies [4ff9d42]
- Updated dependencies [41b5dca]
- Updated dependencies [703ed93]
- Updated dependencies [76509c3]
- Updated dependencies [a6394ba]
- Updated dependencies [41b5dca]
- Updated dependencies [41b5dca]
- Updated dependencies [ce7e68f]
- Updated dependencies [d6ec5d4]
- Updated dependencies [0a6de4d]
- Updated dependencies [1644bb1]
- Updated dependencies [12edcfd]
- Updated dependencies [a479bca]
- Updated dependencies [0102aa8]
- Updated dependencies [7a8d0d8]
- Updated dependencies [e3d051f]
- Updated dependencies [6140b2b]
- Updated dependencies [0699e37]
  - ultimabase@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [20e2cc5]
- Updated dependencies [efc5f10]
- Updated dependencies [fa67fd3]
- Updated dependencies [3646c66]
- Updated dependencies [9e34dc6]
- Updated dependencies [05cc9ce]
  - ultimabase@0.5.0

## 0.4.0

### Minor Changes

- b087ae6: New package, `@ultimabase/jobs`: `defineJob({ name, input, run })` gives a
  job whose `enqueue(input, { after })` writes a run in the current
  transaction, so it exists if and only if the write commits; a job with
  `every` or `cron` and `timeZone` runs on its schedule. `jobsPlugin({ jobs })`
  runs them on every server, each run on one through a five-minute lease,
  retried 10 s later, then twice as long each time, up to ten attempts; a run
  runs at least once, its `id` the idempotency key. `runJobs()`, from
  `@ultimabase/testing`, runs during a test the runs due now and those they
  enqueue (D-221).
- fb807e1: An optional one-to-one moves from the side without the key (D-239). When the
  side that stores the key is optional, `connect`, `create` and `disconnect`
  from the other side leave the old row with no key instead of failing with
  `… cannot be left without one.` From the side that stores the key, connecting
  a row another row holds stays a `UNIQUE_VIOLATION`.
- 69699b2: A relation's other side is named, never found by itself (D-237). A `one`
  without `inverse` stores its key and its target gets no field:
  `author: f.one(() => User)` no longer asks `User` for a `many`. A `many`
  names its other side with `inverse`, which the types require:
  `posts: f.many(() => Post, { inverse: 'author' })`, and both sides of a
  many-to-many name each other. In a one-to-one, the optional side names the
  other and stores no key; the side it names stores the key. The user model of
  `defineRole` lists its roles in
  `roles: f.many(() => Role, { inverse: 'members' })`. GraphQL and OpenAPI give
  a one-sided `one` its target's whole input, `UserCreateNestedOneInput`.
  `StoredRecord` and the types built on it lose their second parameter.
- ebdf8a0: A `one` view reads the one row of a one-to-many `many` that its filter keeps,
  or `null` (D-240): `upcoming: f.one(() => Volume, { from: 'volumes' })`,
  filtered in `.with({ relations: { upcoming: { where: ({ where }) =>
where({ released: false }) } } })`. The filter runs once, at startup, and
  reads no caller; a unique index on the target's key, with a `where` the
  filter keeps, must hold the row single, or the application does not start.
  The view is read like a `one`, by include, select and `is`, `isNot` and
  `is: null`; it is not written and sorts nothing. GraphQL publishes it as a
  nullable field, and OpenAPI leaves it out of inputs and `orderBy`. The
  memory adapter's include of a `one` with a filter reads the first row it
  keeps.
- b5c22b0: A unique index takes `where`, a filter of values, `null`, `equals` and
  `not` on the model's scalar fields: the rows it keeps share no values, the
  others are never in conflict. `postgres()` creates a partial unique index,
  and `memory()` checks the same rows. `where: { deletedAt: null }` lets a
  new row take the unique value of a soft-deleted one (D-215).

### Patch Changes

- 67d5152: `asUser` takes the user's row as a sign-up or a Master read returns it, whose
  read-ruled fields are optional, instead of refusing it (D-203). A user's
  `email` and `passwordSetAt` are optional in the rows a read returns, since
  only the user and Master read them; `ultimabase` exports `UserRowOf` and
  `Hidden` for it.
- 9b491fb: A lost right re-checks only the live reads it may reach (D-196). A delete in the feed tells the stored `one` keys of each deleted row, and a write through a read rule's relation is judged by that level's own conditions: with 10 000 subscribers, a deleted member row or a user leaving a role costs 4 statements instead of 10 000 to 20 000, and the engine is done in under 190 ms instead of 3.6 to 7.4 s. The subscriber who loses rows hears of it after about 150 to 190 ms instead of 65 to 75.
- 9b491fb: A read returns its dates as milliseconds since the epoch and decodes its rows in place, without copying them: 10 000 subscriptions to lists of 1000 rows open in 40 s instead of 52. A date stored with microseconds by another writer rounds down to its millisecond, before 1970 too.
- Updated dependencies [67d5152]
- Updated dependencies [4c2d462]
- Updated dependencies [7accc26]
- Updated dependencies [783fc4b]
- Updated dependencies [f38d1fb]
- Updated dependencies [8dca2cf]
- Updated dependencies [4e1a966]
- Updated dependencies [e4c1252]
- Updated dependencies [11b7633]
- Updated dependencies [6f37f70]
- Updated dependencies [9b491fb]
- Updated dependencies [9b491fb]
- Updated dependencies [b65eb74]
- Updated dependencies [1354efd]
- Updated dependencies [b994e6e]
- Updated dependencies [fb807e1]
- Updated dependencies [69699b2]
- Updated dependencies [4b37376]
- Updated dependencies [d76e882]
- Updated dependencies [ebdf8a0]
- Updated dependencies [b5c22b0]
- Updated dependencies [1d7fda8]
- Updated dependencies [a778695]
- Updated dependencies [adafb1a]
- Updated dependencies [2afc370]
- Updated dependencies [e61e1c2]
- Updated dependencies [844627a]
- Updated dependencies [eb6dbbf]
- Updated dependencies [c9a8228]
- Updated dependencies [501c0cb]
- Updated dependencies [644a24f]
- Updated dependencies [efc4303]
- Updated dependencies [6c1cfe5]
  - ultimabase@0.4.0

## 0.3.0

### Minor Changes

- 6e8ebf6: `testApplication` returns `feed.missed()`, which calls each plugin's `missed` during a test (D-168).
- 0e90622: `testApplication(app).queries(callback)` lists the queries the callback sends to the database, such as `['find User', 'write Invite']`, so a test proves that a refusal reads nothing or that a loop does not query once per row (D-177).
- b06627c: Outside production, `POST /_ultimabase/reset` with the master key empties every model's rows and keeps the tables, for end-to-end tests; an adapter gains a required `empty()`, which the contract suite checks (D-188).
- 8ce42f6: `transaction(run, { isolation: 'serializable' })` runs a serializable transaction, and runs `run` again when the database aborts it for a conflict with another, after a random wait that grows with each attempt, 10 attempts at most (D-183); the tenth conflict fails with the new code `CONFLICT`, status 409 over HTTP (D-179). An adapter's `begin` takes `{ isolation: 'serializable' }`, throws when it cannot hold it, and reports a conflict as `Conflict`: PostgreSQL reports `40001` and `40P01`. `testAdapter` checks that two serializable transactions reading what the other writes never both commit.
- 353c2bf: A string field takes `unique: 'insensitive'`, and a unique index `mode: 'insensitive'`: `Alice` then clashes with `alice`, while each row keeps its case, and the `UNIQUE_VIOLATION` names the field (D-170). `postgres()` makes a unique index over `lower()`, which also serves an insensitive `equals`: run a migration after the upgrade to add it. `@ultimabase/testing` checks an adapter's case-insensitive keys.

### Patch Changes

- Updated dependencies [41cfff6]
- Updated dependencies [7530d07]
- Updated dependencies [6e8ebf6]
- Updated dependencies [760560a]
- Updated dependencies [21b52bc]
- Updated dependencies [134d951]
- Updated dependencies [1195207]
- Updated dependencies [bc4d6de]
- Updated dependencies [9cd2dd4]
- Updated dependencies [f33c16f]
- Updated dependencies [b06627c]
- Updated dependencies [8ce42f6]
- Updated dependencies [b1bc387]
- Updated dependencies [353c2bf]
- Updated dependencies [a7588c3]
- Updated dependencies [aaf123c]
- Updated dependencies [714d3bb]
  - ultimabase@0.3.0

## 0.2.0

### Patch Changes

- Updated dependencies [2c3bf4e]
- Updated dependencies [fd1263e]
  - ultimabase@0.2.0

## 0.1.2

### Patch Changes

- ultimabase@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies
  - ultimabase@0.1.1

## 0.1.0

### Minor Changes

- 0e885c4: The first release: the kernel, its adapters, transports and plugins, the testing helpers and the starter.

### Patch Changes

- Updated dependencies [0e885c4]
  - ultimabase@0.1.0
