# ultimabase

## 1.4.0

### Minor Changes

- b9faac6: `ultimabase` exports `consoleLogger(options?)`, the logger the kernel writes to without a `logger` (D-455). `consoleLogger({ format: 'text' })` writes the readable line on every stream, for a log viewer that parses no JSON; `format: 'json'` writes JSON on every stream; without `format`, it writes text in a terminal and JSON elsewhere, as before. No environment variable chooses the format: `defineApp({ logger: consoleLogger({ format: 'text' }) })`.
- 1254d36: An update that changes nothing writes nothing. With an empty `data`, or one whose every value is `undefined`, `update`, `updateMany`, `updateManyAndReturn`, the `update` of an `upsert` and a nested `update` return the row as it is: `updatedAt` keeps its value, no update hook runs and no live query runs again. Before, the row was written again. The update rule still applies, and a missing row is still `NOT_FOUND`. An application that sent an empty `data` to run a hook or to move `updatedAt` writes a field instead.
- 00feecd: A virtual's `needs` takes a count, exists or aggregate view, and `run` receives its value
  as a `select` reads it: a number, a boolean, or the aggregate's value or `null`. The view
  is read as the caller and stays out of the row unless the query asks for it; a caller
  whose field rule hides the view does not see the virtual, and a live read follows the
  view's rows.
- f224c8e: A partial unique index whose `where` holds no `{ not }` is a target on the server (D-454): `findUnique`, `update`, `delete`, `upsert`, `connect`, `connectOrCreate` and a cursor take its fields and its filter's values, flat, as `{ author: authorId, status: 'open' }`. The create of an `upsert` or a `connectOrCreate` that targets one takes the filter's values for the fields it leaves out, and refuses another value with `INVALID_QUERY`; a create that races another runs once more, as for any unique index (D-417). GraphQL and REST do not take such a target yet.

### Patch Changes

- 684ab38: A query on a model with a `beforeFind` hook, such as one that uses `acl()`, is
  planned once instead of twice: on `memory()`, a read by id takes about 10 %
  less time, and one with 20 conditions 35 to 40 % less.
- 684ab38: Security: a filter that nests `is` or `isNot` on a `oneOf` wrote its operand once per kind at each level, so a request of 500 bytes could hold the server for seconds or exhaust PostgreSQL's memory. A `where` past 250 such copies is now refused with `INVALID_QUERY`; a filter that names its kind, `{ target: { post: { is: ... } } }`, copies nothing. A write of a caller other than Master nests at most 5,000 rows.
- 684ab38: A command refuses an option of another: `npx ultimabase migrate deploy --check` deployed, and now stops with `'migrate deploy' takes no --check`. `migrate check`, `status`, `deploy` and `reset` refuse a `migrations/schema.json` that is not the last migration's, which a merge finished halfway leaves: the next `migrate create` repeated a change already made. The refusal says which file to delete or restore.
- 684ab38: `memory()` averages a decimal field exactly, as PostgreSQL does. It went through a floating-point number, wrong past 15 digits.
- 1254d36: The packages accept the compatible versions of their dependencies (`"hono": "^4.13.28"`, where they asked for `4.13.28` alone): an application takes a security fix of `hono` or `ws` itself, with `yarn up -R hono` or `npm update hono`, without waiting for a release of UltimaBase. `pg` and `kysely` stay at the exact version `@ultimabase/postgres` is tested with.
- 684ab38: A key that a plugin's `caller` gave and no longer gives, such as a right taken away, is gone from a caller that code still holds: the kernel completes it again from its identity. It used to keep the key for as long as the caller was held.
- 684ab38: A list, a `json` value or a date that a `beforeCreate` or `beforeUpdate` hook changes in place stays that of its row: `updateMany` gave the same one to every row, and lost what a hook pushed to a list the write also pushes to.
- 684ab38: The `orderBy` of an included relation takes a list in the types too, as the
  documentation says and as a request already could:
  `include: { books: { orderBy: [{ pages: 'asc' }, { title: 'asc' }] } }`.
  TypeScript refused it.
- 684ab38: A field builder and an index refuse an option they do not take: `f.one(() => User, { optional: true, onDelte: 'cascade' })` compiled, started and did nothing of what it said. It now stops the start with the field, the option and the ones the builder takes. If your application stops there after the update, correct the option or remove it: it had no effect.
- 684ab38: A query that a hook or a `transaction` callback starts without awaiting it, and that runs once the write has ended, is refused with an error that says so. After a write of one statement it used to open a transaction that nobody ended: its row was lost although the call resolved, and its PostgreSQL connection was never freed.
- 684ab38: A create spends less time per row: a field without `validate` waits for
  nothing, a decimal already at its scale is stored as sent, and ids made in the
  same millisecond share their timestamp.
- 684ab38: Live queries test a changed row and hand out the rows of a flush with less work: 10 to 38 % less time per row tested, 22 % less per viewer of a 50-row change.
- 684ab38: A live function follows every field its reads depend on: a relation in a `distinct`, in a `_count`'s `distinct` or in the `distinct` of a count it sorts by, and the field an aggregate's `orderWithin` names. A change to one of them alone left the result as it was.
- 684ab38: The default logger, `consoleLogger`, writes an error's `code` and the errors behind it, its `cause` and an `AggregateError`'s `errors` (D-499): under the stack in text, as `causes` in JSON. A database that refuses connections logged an `AggregateError` without a message, and nothing else. The error's other properties stay out, as they may hold a row's values.
- 684ab38: A very long decimal string is refused at once. Its check took a time that grew with the square of its length: a request with 80,000 zeros in a `decimal` field held the server for several seconds.
- 684ab38: A database lost while live results are computed no longer stops the server. A shared read that failed before another one it was awaited with left an unhandled rejection, which ends a Node process.
- 684ab38: `createMany` and `updateMany` of up to 1000 rows give their `after*` hooks the
  rows the write returned, and no longer read them again: a `createMany` of 100
  rows with an `afterCreate` hook makes one statement instead of eight.
- 684ab38: `files.upload` and `files.copy` inside a `transaction` that has already sent a query no longer wait for ever on `memory()`.
- 684ab38: A message in a file `migrate create` writes stays on its comment's line when an
  enum's value holds a line break.
- 684ab38: Security: `createMany` refuses `create` and `connectOrCreate` on a `oneOf`, as it does on a `one`. Untyped data could write them without the field's create rule seeing the value.
- 684ab38: A filter on every kind of a `oneOf` (`target: { is: … }`) keeps the `OR` written beside it. The `OR` was dropped, in a query, in a read rule and in a `deleteMany`, which then reached more rows than asked.
- 684ab38: A `connectOrCreate` that loses a race to create its row runs once more when it is on a `oneOf`, or when the write also holds an `undefined` value, instead of failing with a unique constraint error.
- 684ab38: Three mistakes in a model stop startup with the field's name. A `default` its
  own field refuses, such as `f.number({ integer: true, default: 1.5 })`, was
  accepted, and every create that relied on it failed. Two `oneOf` kinds that
  store their key under one name, such as kind `bC` of `a` and kind `c` of `aB`,
  lost one of the two. A virtual's `input` no JSON Schema describes, such as
  `z.date()`, stopped startup without saying which virtual.
- 684ab38: The OpenAPI document gives `connect`, `disconnect` and `set` the `ConnectInput { id }` REST takes. It announced any unique set of the target, which the server refuses. A list of a `defineType` a function returns is answered faster, and a nested write of more than about 120,000 rows no longer fails with a `RangeError`.
- 684ab38: A field read rule judges the same record whatever the query selects. A caller who included a relation whose row it cannot read made the rule see `null` in place of its `{ id }`, and a virtual selected without the field it needs was computed even when that field's rule hid it: both could show a hidden field. The rule now always gets the stored keys, and every field it reads.
- cfcf057: `semver` is 7.8.6, which fixes a slow regular expression on long version
  ranges (GHSA-rfgr-cjwv-66j6). UltimaBase reads only the ranges of plugin
  manifests, written in the application's code.
- 684ab38: A `beforeCreate` hook that changes a `json` default in place changes its own row only. The rows created after it got the changed value.
- 684ab38: - `ultimabase migrate create` always names its file after the last one: two files written in the same second, or on a machine whose clock is behind, no longer sort in the wrong order.
  - `app.start()` called while `app.stop()` still closes the database is refused, instead of starting an application whose database closes under it.
  - A start that fails says why, even when the database then fails to stop: that second failure is logged.
  - `ultimabase dev` run by a program no longer crashes when a start is killed as it reports.
  - An application with many models and plugins starts faster: what plugins read of a model is built once for all of them.
- 684ab38: `app.stop()` called while `app.start()` runs waits for the start, then stops the application. It returned at once and left the application running.
- 684ab38: Security: an `update` rule whose filter comes back to its own model through a relation, such as `{ project: { tasks: { every: { closed: false } } } }`, is checked again on the row the update leaves. A user could take a row out of such a rule.

## 1.3.0

### Minor Changes

- 6927cb2: `f.sum`, `f.avg`, `f.min` and `f.max` read an aggregate of a field of the rows a view keeps, as the caller reads them (D-440): `f.sum(() => Volume, { from: 'volumes', field: 'pages' })`. The field is one `Model.aggregate` takes: a number or a decimal for a sum and an average, also a string, an enum, a date, `id`, `createdAt` or `updatedAt` for a minimum and a maximum; a field with a read rule stops startup. Without a filter of its own, it reads the rows its `many` reads, that `many`'s filter included (D-441). A read gets the value, `null` with no row; `where` takes it with its type's operators and `orderBy` sorts by it, so a total no longer needs a column that hooks keep in sync.

  `f.count` and the aggregates take `readRule: false`, as `f.exists` does: they then count or aggregate the rows the target's read rule hides from the caller too, while `beforeFind` still applies.

  GraphQL serves an aggregate with its value's type, nullable, and that type's filter; REST takes it in `select`, `include`, `where` and `orderBy`, and OpenAPI types it. A live query sends the row again when its aggregate changes.

  The adapter contract gains an aggregate of a relation in a read, a `where` and an `orderBy`; the conformance suite of `@ultimabase/testing` covers it.

- 581f209: `asMaster`, from `ultimabase`, is the options of a query run as Master: `Article.update({ where: { id }, data: { featured: true } }, asMaster)` in place of `{ as: master }`, which keeps working. The object is frozen, so no caller can change it for the others.
- 581f209: `allow.caller(rule)` marks a read rule that reads only the caller (D-447). Alone or inside an `anyOf`, it runs once per query with the caller: when it holds, the caller reads every row's value of the field and filters, sorts, aggregates and groups on it, where D-44 kept that to Master. `read: anyOf(author, allow.caller(isEditor))` lets the editors search the notes of every article, and the authors still read only their own. An `allOf`, or a rule of one's own that calls the marked rule, still counts as a read rule.
- 9331864: `findUnique`, `update` and `delete`, and a nested `update` or `delete` of a `many` relation, take filters next to their unique target (D-437). The row must also match them, or it is not found: `findUnique` returns `null`, a write throws `NOT_FOUND`. The check holds under concurrent writes, so `update({ where: { id, status: 'pending' }, data: { status: 'accepted' } })` succeeds once.

  `upsert`, `connectOrCreate`, `cursor` and the transports still take the target alone; REST now refuses a nested `update` or `delete` whose `where` names more than one unique set, as GraphQL does.

- 581f209: `groupBy` takes `truncate`: a `date` or a `dateTime` of `by` groups by its day, week (from Monday), month, quarter or year, and a `dateTime` by its hour too; a group's key is the start of its unit, a `'YYYY-MM-DD'` string for a date and a `Date` for an instant (D-448). A `dateTime` needs `timeZone`, an IANA name such as `Europe/Paris` (PostgreSQL reads an old name `Intl` gives, as `Asia/Calcutta`, by its current one, and refuses a name it does not know with `INVALID_QUERY`, D-452), and a day a clock change skips or repeats starts as PostgreSQL's `date_trunc` says, in `memory()` too: `Model.groupBy({ by: ['createdAt'], truncate: { createdAt: 'day' }, timeZone: 'Europe/Paris', _count: true })`.

  `aggregate` and `groupBy` take `_first` and `_last`: a field's value on the first and the last row in `orderWithin`'s order, one field with its `nulls`, ties broken by `id`, `null` included (D-449). `orderBy` and `having` take them as they take `_min`; a field with a read rule stays Master's.

  The adapter contract gains `truncate` on a group key and the `first` and `last` operations with their `within` order; the conformance suite of `@ultimabase/testing` covers them, clock changes included.

- aad3eeb: `f.virtual(output, { lazy: true })` keeps a virtual without `input` out of the default row (D-453): it is computed only when a `select` or an `include` names it, and the row's type leaves it out otherwise, as a relation. A virtual that queries another model no longer runs on every read and write without `select`, server code's included. REST leaves it out of a row read without `select`, and OpenAPI out of the row's `required`; GraphQL, which always selects, does not change.
- 581f209: `npx ultimabase migrate check` says, without a database, whether the migrations lead to the models. It exits 1 with the refusal `migrate deploy` would print. A pull request's checks can run it to catch a merge that left a pending migration before the base branch's, or models changed without a migration (D-445).
- 527f6a2: `f.count(() => Report, { from: 'reports' })` reads how many rows a view keeps, as the caller reads them (D-438). Without a filter in `.with({ relations })` it counts the rows its `many` reads, that `many`'s own filter included (D-441); with one, the rows the filter keeps. An `f.exists` takes no filter either, now, and reads then whether its `many` has a row; a `many` or `one` view still stops startup without one. `distinct: ['reporter']` counts the different values of those fields instead. A read gets an integer, never `null`; `where` takes it with the number operators and `orderBy` sorts by it, so a list can filter and sort on "3 reporters or more" without a column that hooks keep in sync. An exists now sorts too, `false` first.

  GraphQL serves it as `Int!` with `IntFilter` and `SortOrder`, and sorts an exists with `SortOrder`; REST takes it in `select`, `include`, `where` and `orderBy`, and OpenAPI types it `integer`. A live query sends the row again when its count changes.

  The adapter contract gains the count of a relation in a `where` and an `orderBy`, with its `distinct` keys; the conformance suite of `@ultimabase/testing` covers it.

- 581f209: A function's `run` receives `expires(at)`: its result stops holding at `at`, and a live function runs
  again then, though no write happened (#450). A live function's expiry now reruns that function alone,
  without building its caller and its connection's other live reads again.
- 581f209: An index of `defineModel` takes `nulls: 'equal'`: a unique index then compares missing values too, so two rows that both lack a value clash, as PostgreSQL's `nulls not distinct` does (D-450). It needs `unique: true` and no `contains`, takes `where` and `mode: 'insensitive'`, and anything else is a type error and refused at start: `indexes: [{ fields: ['page', 'source', 'campaign'], unique: true, nulls: 'equal' }]`.

  `postgres()` creates the key with `nulls not distinct`; setting or removing the option drops the key and creates it again, and the migration fails while two rows share its values, missing ones included. `memory()` refuses the same rows, and the conformance suite of `@ultimabase/testing` covers them.

### Patch Changes

- 472467d: A virtual given a read rule, `f.virtual(schema).with({ access })`, is typed optional in the rows a query returns, with or without `select`, as the documentation says of every field a read rule hides: a caller the rule refuses gets a row without it. Its type said it was always there, so `row.rank.toFixed()` compiled and threw for that caller. The GraphQL and REST schemas already served it as nullable.
- 472467d: `migrate deploy` and `migrate status`, when a clean merge left a branch's pending migration before the base branch's newest one, no longer advise `migrate create`, which wrote an empty migration and kept the history out of order. They say what the conflict-marker message says: `migrations/schema.json holds the models, and <file> was written for others: a merge left your pending migration before it. Take the base branch's schema.json, delete your pending migration, then run npx ultimabase migrate create <name> again.`
- 581f209: A sync that refuses to lose data, from `dev` or `sync`, now names the migration of `migrations/` that already holds the change, and offers only `sync --force`, instead of asking for a migration already written (D-446).
- 472467d: An `exists`, a `count` or an aggregate view takes a field read rule in `.with({ access })`, as the documentation says of every field: the types refused the `.with`, which turned the whole model's record type into its plugins' fields. The view a rule may hide reads as optional, as a field with a read rule does.

## 1.2.0

### Patch Changes

- e725655: The npm page shows an example of the package, checked against the repository's examples, and npm lists its keywords. The `ultimabase` page shows the repository's README.

## 1.1.0

### Minor Changes

- a3cccfd: `Model.count({ where, distinct })` counts the rows `findMany` keeps with the same `distinct`: the
  different values of its fields, a row with no value as one (D-421). The read rule and `beforeFind`
  select the rows first, and a field with a read rule is refused to a caller other than Master. The
  adapter contract's `CountRead` takes `distinct`; postgres counts a `select distinct`, and the
  contract suite checks it.
- 3351dff: A model's `beforeCreate` and `beforeUpdate` hooks type each field's value as validation gave it, as
  they receive it (D-412): a file reads its `FileOf<O>`, so a hook derives a field from its inline
  values in the same write; an ACL reads an `ACL`, a `json` field its schema's output.

  Type fix (D-414): the values are unchanged at run time, but a hook written against the old types
  may no longer compile. A `json` field without a schema reads `unknown`, as its record does, and is
  narrowed before use; a file field reads its file, not its id.

- 44fd95d: A query's `where` filters a single plugin field, a file field for instance, on its presence:
  `{ attachment: null }` or `{ attachment: { not: null } }` (D-404). GraphQL types it as
  `PresenceFilter`, and OpenAPI as the component of the same name.
- cdf3467: A plugin's `hooks` may be a function of the model that returns its hooks, so a
  model the plugin gives no update hook updates its rows without reading them
  first. A plugin reads which writes a model's `access` rules decide in its
  `writeRules`.
- 6d4666a: A read in server code locks the rows it finds until its transaction ends with `lock: 'update'`, on
  `findMany`, `findFirst`, `findUnique` and their `OrThrow` (D-418). A hook that reads another row then
  reads it as committed: a board's write that locks its pieces waits for a piece that moves meanwhile.
  The read throws outside a transaction, where nothing would hold the lock; REST and GraphQL take no
  `lock`.
- 782d6e6: Two concurrent `upsert` of one row no longer fail with `UNIQUE_VIOLATION` (D-417): the second's
  create is undone and the upsert runs once more, so it updates the row the first created. A
  `connectOrCreate` connects it the same way. Adapters may implement the optional
  `Transaction.savepoint`; the PostgreSQL and memory adapters do.

### Patch Changes

- cdf3467: A create or an update whose model has only a `*Commit` hook gives the hook the row the write
  returns, when the caller reads the whole row (D-423): one statement fewer for each run a job
  enqueues. The round-trip contract expects one trip fewer for it.
- 251d2bd: A hook's `upsert` or `connectOrCreate` that loses a create race no longer undoes the write that
  ran the hook: it rolls back to a savepoint and runs once more (D-428). Before, a `create` whose
  `afterCreate` upserted a row that another request created meanwhile returned a row that was never
  stored.
- 251d2bd: An `after*` hook that changes its record's list, json or date value in place no longer changes the
  row its write returns, and a change the caller makes to that row inside `transaction()` no longer
  reaches the `*Commit` hook (D-429). A hook whose row another write in the same transaction changed
  while its own write was answered now reads it again.
- 3a9949f: A create or an update of one row with an `after*` hook gets the row for the hook from the write
  itself, one statement fewer (D-423). The round-trip contract expects one trip fewer for it.
- cbd484c: A row read in a transaction is read again only after a write that may change it: one to its
  model, to a model its keys follow, or an own statement (D-426). An `after*` hook that writes
  another model, as one that enqueues a job or attaches a file, keeps its row: one statement fewer
  for each, and a `createMany` with such a hook reads its rows a few at a time again. A create or
  an update whose hooks left its row gives the caller the row the write returned. The round-trip
  contract expects one trip fewer for a create with an `afterCreate` hook.
- 7e2d7d3: Security fix: a rule's or a `beforeFind` hook's `where(...)` throws on a key set to `undefined`, such
  as a shared filter an import cycle leaves unloaded, rather than match every row (D-413). It refuses
  what was accepted before, in a patch version (D-397): a condition a rule may skip is left out of the
  filter, as `where({ ...(team === undefined ? {} : { team }) })`.
- 251d2bd: A hook that writes the model its row's `one` key points to, as one that updates a parent's count,
  no longer makes its write read the row again.

## 1.0.0

### Major Changes

- fd85be5: UltimaBase 1.0 is ready for production (D-397). From 1.0, a change that breaks an application's code, a client's request or stored data comes only in a major version, and the documentation's page Upgrading says what to change. Upgrading from 0.7: https://ultimabase.dev/docs/upgrading

### Minor Changes

- 20aec1b: The application's code logs with the application's logger, its lines named `app` (D-364): a function's `run` receives `logger`, bound to `{ function: name }`; each hook receives `logger`; a route reads `c.var.logger`; a job's `run` receives `logger`, bound to `{ job: name, run: id }`.
- 8f82820: `ultimabase dev`, `sync`, `reset`, `migrate create` and `generate` also load the `.env.local` beside the config, whose values win over the `.env`'s; a variable already set still wins over both. The starter's `.gitignore` lists `.env.local`.
- 1b9515a: `f.exists(target, { from, readRule: false })` reads whether its view keeps a row the caller cannot read, as a user blocked by someone whose blocks only they read. Only the boolean tells; the target's `beforeFind` still applies, and a `many` or `one` view refuses `readRule`.
- 51f8f04: An error line with an `err`, logged by the application's code or a plugin, as `logger.error({ err: error }, 'The join failed.')`, gets a `correlationId` unless it has one and is published on `ultimabase:error`, as the kernel's failures are: with `sentryPlugin()` it is a Sentry issue, with no `Sentry.captureException` beside it (D-381).
- 4b2278d: A redirected delete is given every row it removes, `where: { id: { in: ids } }`,
  in one call per model: a plugin writes them with `updateMany`, and a
  `deleteMany` into the trash makes one write, not one per row.
- 1520a09: The kernel publishes each model operation, hook, virtual field and function on Node's tracing channels `ultimabase:operation`, `ultimabase:hook`, `ultimabase:virtual` and `ultimabase:function`, nested, and each error the server logs at error level on `ultimabase:error` with its correlation id. A tool such as an error tracker subscribes to them; without a subscriber, nothing is built.

### Patch Changes

- b2aa312: `defineModel`, `defineUser`, `defineRole` and `defineFunction` refuse a key they do not take, as
  `hooks` or `access` given to the definition instead of `.with()`, which was dropped unread (D-370).
- 94145f9: `ultimabase dev` run by a program, its output not a terminal or `CI` set, exits with code 1 when its first start fails, instead of waiting for a file change. A test runner that starts it fails at once.
- 4b2278d: An upload inside a transaction that rolls back no longer leaves its objects in storage for good:
  its rows are written apart from that transaction, so the sweep deletes them within the hour.
- 3099475: `migrate` says when `migrations/schema.json` holds merge conflict markers, and the PostgreSQL docs say how to write a pending migration again after merging the base branch.
- 4b2278d: Only Master links a role through a `many` field the developer adds to the role model, from either
  side. A client allowed to write the other model, such as `Perm.update` with
  `roles: { connect: [{ id: admin.id }] }`, linked a role and is now refused with `ACCESS_DENIED`. A
  write rule the developer gives such a field no longer opens it; its read rule still applies.
- 4b2278d: A plugin's command applies to the rows it reads, not to the rows under them: `Post.trash.findMany({ include: { author: true } })` reads the author as any read does, where a deleted post's live parent read `null` before.
- 4b2278d: A virtual field's queries no longer run as the plugin command that read its row: read from a soft-delete trash, a virtual that counts the rows counted the trash instead of the rows not deleted.

## 0.7.0

### Minor Changes

- 1f34e7a: Two `migrate deploy` of different code at the same time no longer leave the older snapshot stored,
  which made every production start refuse: the deploy that read the database before the other ran
  is refused with `Another deploy changed the database meanwhile: deploy again.`, and applies no file
  of its own after the other's. Identical deploys, such as replicas deploying at start, still pass.

  For adapter authors: a deploy `Run` holds `known`, every file name the code holds. `apply` refuses
  the deploy, under its lock, when the database applied a file `known` does not name.

### Patch Changes

- 1f34e7a: A plugin's async `changed`, `lost`, `missed` or `started` that rejects is logged at `error`, as one that throws, instead of ending the process.
- 1f34e7a: A `connectOrCreate`'s `where` on a field the caller may not read is refused with `INVALID_QUERY`, as
  a find's is: it no longer tells who holds a value the caller cannot see.
- 1f34e7a: An index over no field is refused at start, naming its model: PostgreSQL could not create it, and a unique one let `findUnique({ where: {} })` return the first row.
- 1f34e7a: A json path filter refuses `constructor`, `toString` or `__proto__` as an operator with `INVALID_QUERY`, as any unknown operator; they used to select wrong rows or fail with a server error.
- 1f34e7a: The default logger writes a field holding a BigInt or a cycle as `inspect` shows it, instead of throwing from the `catch` that logs it.
- 1f34e7a: `memory()` reads a one-to-many relation through an index instead of scanning the whole related table for each row: an `include`, a `_count` or a `some` on 1,000 rows of 10,000 related ones took 180 ms; now under 25 ms.
- 1f34e7a: `memory()` searches a long row in milliseconds, and finds and ranks it as PostgreSQL does: a word keeps its first 255 positions, none past 16,383. A row of 80,000 words took 15 s to filter and 42 s to rank.
- 1f34e7a: `memory()` checks unique keys on the rows a write changed only: a create on a table of 40,000 rows with a unique field took 13 ms, now 1.5 ms.
- 1f34e7a: Over a GraphQL WebSocket, `signUp`, `signIn` and `changePassword` are refused with `BAD_REQUEST` before anything is written: a sign-up no longer creates its user, nor a password change its password, then fails at the cookie. `client.cookies.settable` says whether a cookie can be set, and auth's API gives `needsCookies(client)` to refuse the same way.
- 1f34e7a: A start that fails on the database's tables stops the database once, not twice.
- 1f34e7a: An `updateMany` whose `beforeUpdate` hook stamps each row with a date stays linear: 8,000 rows went
  from about 3 s to 60 ms.
- 1f34e7a: A write nested more than 32 levels deep is refused with `INVALID_QUERY` at its 33rd level, for every caller, instead of running out of stack over REST and GraphQL (D-350).

## 0.6.0

### Minor Changes

- 778bbbc: A plugin's own model relates to the application's user model through `AppUser`: `user: f.one(() => AppUser, { onDelete: 'cascade' })`. Startup resolves it to the model `defineUser` declares, and the user model gains no field. Auth's sessions and linked accounts, and password's hash and tokens, now hold their user this way, and the column `user_id` becomes a `uuid` with a foreign key to the user. Deleting a user through UltimaBase deletes them in its transaction. The foreign key does not cascade, since the kernel runs the cascades (D-54): a delete in raw SQL deletes them first, or fails at commit. Before `migrate deploy`, delete the rows whose user no longer exists, or the cast to `uuid` and the foreign key fail; with the user model stored in `"user"`:

  ```sql
  delete from "auth_session" as "row" where not exists (select from "user" where "user"."id"::text = "row"."user_id");
  delete from "auth_account" as "row" where not exists (select from "user" where "user"."id"::text = "row"."user_id");
  delete from "password_hash" as "row" where not exists (select from "user" where "user"."id"::text = "row"."user_id");
  delete from "password_token" as "row" where not exists (select from "user" where "user"."id"::text = "row"."user_id");
  ```

- 2bccedd: A completed caller is kept for the same identity until a model that a plugin with `caller` owns or is used by changes, a link from or to it included, so a role given or taken counts from the next request without reading the roles at every one. The feed gains `lost`, which an adapter calls when its changes may stop coming, before `missed`; a plugin takes it with a `lost(context)` part.
- 2f1baf1: A database the server cannot use answers `UNAVAILABLE`, not `INTERNAL` (D-335): every pool connection stayed busy, or the server cannot be reached. REST answers it with 503 and `Retry-After: 1`. GraphQL, as for every error, answers HTTP 200 with the code in `errors[].extensions.code` and `extensions.details.retryAfter`: a client that retries from the HTTP status reads the code instead. The reason is logged at `error`. `UNAVAILABLE` is now a kernel code.
- 945b1b3: `migrate deploy` and `reset` show, under `Applied <file>.`, the rows each `insert`, `update`, `delete` or `merge` statement of the file changed, `0` included:

  ```text
  Applied 20261108_orphans.sql.
    delete from "auth_session" as "row" where not exists (select from "user" where "…: DELETE 0
  ```

  An adapter's `migrations.apply(run, counted?)` takes a second parameter: `counted` hears `{ at, statement, command, rows }` for each such statement once its file is committed. An adapter that does not call it keeps working, and its deploys print no counts.

- 41b5dca: A required field added with a fixed default now keeps it as its column's default, where the plan dropped it in the same transaction. Code still running without the field can then still insert during a rolling deploy. A list without a default keeps `'{}'`. A change of the column's type drops the default. `migrate create` writes a comment below an added list that no default fills, so that the file says the stored rows hold it empty: `-- The stored rows hold an empty "Account.languages": fill them here if the model needs a value.`
- 41b5dca: A list takes `size: { min, max }`, as a `many` does: `f.enumOf(Language, { list: true, size: { min: 1 } })`. The bound holds after the hooks, so a `beforeCreate` may fill the list, and on what `push` and `remove` leave. A write outside it fails with `VALIDATION_FAILED`. PostgreSQL enforces it too, with a check of its own, and the schemas state it in the field's description.
- 0699e37: A create or an update that references a row another transaction is updating no longer waits for that transaction: on PostgreSQL an update locks its rows with `FOR NO KEY UPDATE`, as PostgreSQL's own update does, and only a delete keeps `FOR UPDATE`. An adapter's `Read.lock` and `Check.lock` are now `'update'` or `'delete'`, the new type `Lock`, in place of `true`.

### Patch Changes

- e97378e: `createMany` and `updateMany` on a model with an `after*` hook no longer read each row alone: 5000 rows take 0.2 s instead of 3.5 s on PostgreSQL. A hook still sees what an earlier hook wrote.
- f808da8: A delete that runs hooks or a cascade no longer slows down with the square of its rows: `deleteMany` of 20000 rows with a `beforeDelete` hook takes 0.3 s instead of 3.1 s.
- 7c20553: `updateMany` and `deleteMany` read back only the ids of the rows they count: on 200000 rows, twice and three times as fast.
- 4ff9d42: `memory()` tells realtime of a write of 120000 rows or more instead of crashing the process.
- 41b5dca: In `beforeCreate`, a field with a default is no longer `undefined` in the type of `data`: the hook runs after the defaults, so `data.status ?? 'inProgress'` can become `data.status`. A function default that may return `undefined` keeps its field possibly `undefined`, and so does a list without a default.
- 703ed93: Making an id is seven times cheaper, which takes 12 % off `createMany` of many rows.
- 76509c3: `memory()` finds a value in a long `in` list without comparing it with every item, so `updateMany` and `deleteMany` on a model with hooks no longer slow down with the square of their rows.
- a6394ba: A json value nested more than 1000 levels deep is refused, instead of running out of stack with a 500 (D-330): `VALIDATION_FAILED` in a write, `INVALID_QUERY` in a filter. REST answers them with a 400; GraphQL, as for every error, with its code in `errors[].extensions.code` and HTTP 200.
- ce7e68f: A live viewer ends again when its session is revoked or its user is deleted, and is rebuilt when one of its roles is taken away, though a request with the same token came first (D-343). Since the caller cache, a viewer built on a kept caller recorded no read and stayed open until its refresh, 300 s by default.
- d6ec5d4: A live list no longer stays wrong for good after concurrent writes, with rows missing or out of order or `hasMore` false: it refills from the sort keys it holds, not from where its last row has moved to.
- 0a6de4d: A live read with a virtual field costs less for each row it holds: with 1000 subscribers on a list of 1000 rows, the last of them hears of a write 31 % sooner.
- 1644bb1: Subscribers whose virtual fields read the same thing share one statement during a change: 1000 subscribers on one list went from 1002 statements a write to 3, and the last of them hears 53 % sooner.
- 12edcfd: A `memory()` write costs what it changes, no longer every row stored: one create with 100 000 rows stored takes 0.24 ms, where it took 14 ms, and a seed of 10 000 single creates 0.4 s, where it took 17 s. A read, update or delete by id tests only the rows it names. A failed write still changes nothing.
- a479bca: A nested `update`, `delete` or `connectOrCreate` on a list reads the rows its items name at once, where it read them one by one: 500 items take a third less time, and a `connectOrCreate` less than half. A unique index now types as the target of a nested write and of an include's `cursor`, as at the root.
- 0102aa8: A transaction whose database connection is lost rejects with the error that failed it, no longer with the error of the ROLLBACK the dead connection refuses: an error the callback throws, such as a `PublicError`, keeps its code.
- 7a8d0d8: A user's `update`, `delete` or `upsert` by a unique field, under rules that do not read `record`, no longer reads the row first: the rules' filters are checked in the write's own statement, one round trip instead of five, 70 % faster on PostgreSQL. A rule that reads `record` still gets the row, and the errors do not change. An update that sets none of the fields its rule's filter reads skips the count after the write.
- e3d051f: A nested `set` of 120000 rows or more links and unlinks them instead of failing.
- 6140b2b: An update by a unique field other than `id`, such as `slug`, and the update branch of an `upsert` load no row when nothing needs it: one round trip instead of four, 60 % less time. An `upsert` that creates takes two round trips instead of four.

## 0.5.0

### Minor Changes

- efc5f10: A live list counts a nested `many` at the smaller of its `take` and its
  `size.max`: `images(first: 100)` on a `size: { max: 10 }` relation counts 10
  rows toward `maxLive`, not 100. A model's `ExposedModel` lists its bounded
  relations as `sizes`.
- fa67fd3: `f.many(() => Membership, { inverse: false })` declares a many-to-many on
  one side only: its target gets no field, and no transport publishes one. It
  reads, writes, filters, counts and sorts as any many-to-many, takes
  `within`, and refuses `size`. `postgres()` names its join table after the
  declared side, `task_assignees`. Live queries follow it (D-248).
- 3646c66: A `one` view whose filter is only `{ user: { viewer: false } }` reads the
  other row of a pair: a member reads the other member, anyone else `null`.
  Its `many` takes `size: { max: 2 }` and the target a unique index on the key
  and the relation. A `one` view that finds two rows fails the read (D-249).

### Patch Changes

- 20e2cc5: `f.enumOf(undefined)` names its likely cause: two model files importing each
  other, one reading the other's values before they are defined.
- 9e34dc6: A `sync` refusing to drop a field a `oneOf`'s key may be no longer suggests a `dbName` the `oneOf` refuses: it says `sync --force` loses the data and `migrate create` writes the rename.
- 05cc9ce: `migrate create`'s hint for a table that looks renamed, a model's or a join's, now renames its keys and indexes too, one statement per line: following it gives the database a fresh sync gives. It renamed the table alone, which kept the old key and index names, and a join that moved to its other side kept its old key order, so the next migration failed.

## 0.4.0

### Minor Changes

- 4c2d462: Every field builder and `defineFunction` take `deprecated`, a non-empty
  string that says why clients should stop using it and what replaces it.
  GraphQL shows `@deprecated(reason:)` on the field in the model's types and
  inputs, on a virtual field and on a function's field; OpenAPI shows
  `deprecated: true` with the reason ending the description. Only a field a
  create may leave out is deprecated: on a required one, `deprecated` fails to
  compile and stops the start (D-216).
- 7accc26: Each plugin declares the codes its errors carry in its types' `errors`, and `ultimabase` exports `ErrorCodeOf<typeof app>`: the kernel's codes and those of each plugin the application lists, for a client to type its messages against (D-206). A GraphQL document the schema refuses, as an unknown field, now carries `extensions.code: 'BAD_USER_INPUT'`, as REST's refused query.
- 783fc4b: `f.exists(target, { from })` declares a read-only boolean: whether the view
  of that `many`, filtered in `.with({ relations })`, keeps a row for the
  caller. `select` and `include` take `true`, and `where` takes `true` or
  `false`; it sorts nothing, is not counted and is not written. GraphQL reads a
  `Boolean!` and filters on a `Boolean`; REST and OpenAPI read and filter a
  `boolean` (D-246).
- 8dca2cf: `ultimabase generate` writes the files plugins declare with the new `generate` hook, without starting the database or opening a port; `--check` exits 1 when one is out of date, for CI. The GraphQL plugin's `generated` schema file goes through it, and `ultimabase dev` now logs `Wrote <path>.` for it (D-201).
- 4e1a966: `httpPlugin` answers `GET /health` and `GET /ready`, before every route.
  `/ready` answers 503 until every plugin started, once the stop began, and
  while a check a plugin added with `plugins.http.ready(check)` fails. On
  `stop`, the server keeps serving for `drain` milliseconds, 5000 in
  production, before the plugins stop. Plugins get two hooks: `started`, once
  every plugin started, and `stopping`, before any plugin stops (D-204).
  Until every plugin started, every other request and upgrade answers 503
  `UNAVAILABLE`, Master's too (D-207).
- 11b7633: `IssueCodeOf<typeof app>` types the codes the plugins give a
  `VALIDATION_FAILED` issue, which a plugin declares in its types' `issues`.
  The password plugin declares `PASSWORD_LENGTH`, `PASSWORD_IS_EMAIL` and
  `PASSWORD_BREACHED` (D-231).
- b65eb74: A `many` facing a `one` takes `size: { min, max }` (D-242): each parent a
  write or a transaction touches holds `min` to `max` rows at its end, or the
  write is refused with `RELATION_SIZE`, `details: { model, field, id, min,
max, size }`, and nothing of it is kept. Every path counts: nested and bulk
  writes, moves from either side, deletes, cascades and `setNull`; deleting
  the parent is never refused by its own bound. Each write locks the parents
  it touches, so concurrent writes cannot pass the bound together. A
  many-to-many or a view with a `size` is refused by the types and at startup.
  HTTP sends `RELATION_SIZE` as 409, and the GraphQL and OpenAPI schemas state
  the bound in the field's description: `Holds 2 to 4 rows.`
- 1354efd: `.commands<T>(build)` adds the application's commands to a model, typed by
  its interface: `Match.end(id)` next to `Match.update(…)` (D-217). They run
  on the server only. A plugin's command named `paginate`, `paginated` or
  `commands` is now refused instead of being overwritten by the model's method.
- b994e6e: `Model.exists({ where }, options)` says whether the caller reads a row
  `where` selects, reading at most one; server code only (D-244).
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
- 4b37376: `f.oneOf({ post: () => Post, photo: () => Photo }, options)` declares a
  relation to one row of one of its kinds, each kind's model naming it back
  from a `many`. A row reads `{ kind: 'photo', photo: { ... } }`, which
  TypeScript narrows on `kind`; a write names its kind, as
  `{ connect: { photo: { id } } }`; a `where` filters through a kind, through
  the fields every kind shares, or by `kind`. `postgres()` stores a foreign key
  per kind and a check that one is set. GraphQL serves an object type,
  `CommentTarget { kind, post, photo }`, with its filter and `@oneOf` inputs;
  REST and OpenAPI take and type the same shapes; live queries follow it
  (D-247).
- d76e882: A `one` view's filter can pin a relation to the user model with
  `viewer: true`, at its top level: each signed-in user reads their own row,
  and a visitor and Master read `null`. A unique index on the target's key and
  the pinned relations holds the row single; startup refuses `viewer: false`
  and a `viewer` inside `OR`, `NOT` or a nested relation (D-245).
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
- 1d7fda8: `ultimabase` exports `QueryOptions`, the `{ as }` every query, model command
  and `fn.run` take; auth, files and password use it instead of their own
  copies.
- a778695: A field with a read rule is optional in the rows a query returns, in a
  `select` and an `include` too: `post.title` reads `string | undefined`, as
  the row leaves it out when the rule hides it (D-199). `allow.public` and
  `allow.readOnly` are no read rule, so their fields stay required.
- adafb1a: A `one` relation takes `within`, which keeps its target in the row's parent:
  `within: 'project'` refuses a task whose milestone belongs to another project,
  and `within: { project: 'id' }` a project featuring another project's
  milestone (D-220). The write is refused with `VALIDATION_FAILED`, its issue on
  the field it moved. `postgres()` keeps it too, with a composite foreign key
  checked at commit.
- 2afc370: A rename hint lists every added column a removed one may be, and never names one added column for two removals (D-232).
- c9a8228: The types check the field names of `from` and `within` (D-238). A view's
  `from` names a `many` of its model that stores its rows, or fails on the
  field; the target's side of a `within` names a field of the target, or
  fails on `defineApp`, as an unknown `inverse` does. The startup checks are
  unchanged.
- 644a24f: `within` needs no `many` of the parent (D-243): a `one` or a many-to-many kept within a parent starts when nothing names the target's `one` to it. A write that links a target whose parent it does not hold reads that parent by key first, in its transaction.
- 6c1cfe5: A model's `create`, `update`, `delete` or `write` rule may return
  `where(filter, error?)`, as a read rule does (D-214). An update's row matches
  the filter before and after the write, a delete's before, a create's after,
  with the relations it connects or creates; a row outside it refuses the whole
  write with the given `PublicError`, or `ACCESS_DENIED`. `isOwner` still tells
  a read rule from a write rule now that both receive `where`.

### Patch Changes

- 67d5152: `asUser` takes the user's row as a sign-up or a Master read returns it, whose
  read-ruled fields are optional, instead of refusing it (D-203). A user's
  `email` and `passwordSetAt` are optional in the rows a read returns, since
  only the user and Master read them; `ultimabase` exports `UserRowOf` and
  `Hidden` for it.
- f38d1fb: A filter nests at most 32 levels: deeper, it answers `BAD_USER_INPUT` instead of running out of stack with `INTERNAL` (D-228).
- e4c1252: `httpPlugin()` limits each client address to 600 requests and upgrades a
  minute, answering 429 `TOO_MANY_ATTEMPTS` with `Retry-After` past it, before
  any session is read (D-218). `rateLimit: { requests, window }` changes the
  limit and `rateLimit: false` turns it off. An IPv6 address counts by its /64;
  a local or private address is never counted; the master key passes.
- 6f37f70: A schema's issue keeps its code when it is in capitals, as `NAME_LENGTH`;
  a library's, as Zod's `too_small`, is left out. The password's refusals
  carry `PASSWORD_LENGTH`, `PASSWORD_IS_EMAIL` and `PASSWORD_BREACHED`, and
  within a function they share the input's path, as
  `['input', 'newPassword']` (D-224).
- 9b491fb: A live read plans its rows' read once per caller, its read rules and `beforeFind` included, instead of on every write it follows, opens with one query of the fields it needs, and keeps each row as its sort keys alone (D-195). A write followed by 10 000 subscribers on one list of 25 rows sends its last message in about 155 ms instead of 260; a subscription to 1000 rows holds 163 KiB instead of 305, and 10 000 of them open in 28.5 s instead of 54.
- 9b491fb: A lost right re-checks only the live reads it may reach (D-196). A delete in the feed tells the stored `one` keys of each deleted row, and a write through a read rule's relation is judged by that level's own conditions: with 10 000 subscribers, a deleted member row or a user leaving a role costs 4 statements instead of 10 000 to 20 000, and the engine is done in under 190 ms instead of 3.6 to 7.4 s. The subscriber who loses rows hears of it after about 150 to 190 ms instead of 65 to 75.
- e61e1c2: `POST /_ultimabase/reset` no longer fails with `deadlock detected` when a
  request writes while it runs: it waits for the running requests and holds
  new ones until the database is empty, and fails after 5 seconds rather than
  waiting forever.
- 844627a: A many-to-many written from its other side runs this side's field rule too,
  and only Master gives a role: a user who may edit their own row no longer
  becomes an Admin by connecting `roles` (D-213).
- eb6dbbf: A transaction rolls back or commits only once every query in it has settled
  (D-208): a query that fails beside others of a `Promise.all` no longer sends
  `ROLLBACK` while they still wait on the connection, which `pg` warned of.
  A query the callback does not wait for belongs to the transaction from its
  call.
- 501c0cb: A many-to-many takes `within: 'project'` on one side: every row it links has
  the row's `project`, and a write that links two rows of different projects,
  from either side, or moves a linked row to another project, is refused with
  `VALIDATION_FAILED` (D-236). `postgres()` stores each link's parent in the
  join table, with a foreign key per side, `on update cascade`, checked at
  commit; `migrate create` fills the column and adds the keys.
- efc4303: A relation kept `within` a parent links no target while the row's parent is
  unset: the write is refused with the relation's usual issue, and so is
  emptying the parent while a target is linked. A delete that empties the
  parent empties the target first. `postgres()` adds a `_within_check` beside
  the `within` key when the parent is optional (D-235).

## 0.3.0

### Minor Changes

- 41cfff6: `ultimabase dev`, `sync`, `reset` and `migrate create` load the `.env` file beside the config; `start`, `migrate deploy` and `migrate status` never read it (D-171).
- 6e8ebf6: `testApplication` returns `feed.missed()`, which calls each plugin's `missed` during a test (D-168).
- 760560a: A query function can return a page of a model (D-182): its output is `Model.paginated()`, at the root or in a `defineType` field, and `run` returns `Model.paginate({ where, orderBy }, { as })`. GraphQL serves the model's connection with its page arguments, REST answers as the model's list route, with flat parameters at the root and one JSON parameter named by the field's path in a type; `totalCount` is counted only when asked. A page cannot be live.
- 21b52bc: A non-unique index names `id`, `createdAt` and `updatedAt`, as `indexes: [{ fields: ['room', 'createdAt', 'id'] }]`; a unique index still refuses them (D-174).
- 134d951: A `validate` function that throws a `PublicError` gives its issue the error's `code`, next to its message, over REST and GraphQL too.
- bc4d6de: `definePlugin` takes no `manifest` for a plugin of the application: its
  versions are not checked and it logs no warning. A published plugin still
  passes its `package.json` (D-172).
- 9cd2dd4: `ultimabase` exports `PluginContext<T>`, the context of a plugin's `start`, `stop`, `api`, `identify`, `caller`, `changed` and `missed`, to type a helper they share (D-167).
- f33c16f: A field with `allow.public` or `allow.readOnly` has no read rule: every caller filters, sorts and searches on it, and GraphQL and OpenAPI type it non-null when it is required; writes to it are checked as before (D-176).
- b06627c: Outside production, `POST /_ultimabase/reset` with the master key empties every model's rows and keeps the tables, for end-to-end tests; an adapter gains a required `empty()`, which the contract suite checks (D-188).
- 8ce42f6: `transaction(run, { isolation: 'serializable' })` runs a serializable transaction, and runs `run` again when the database aborts it for a conflict with another, after a random wait that grows with each attempt, 10 attempts at most (D-183); the tenth conflict fails with the new code `CONFLICT`, status 409 over HTTP (D-179). An adapter's `begin` takes `{ isolation: 'serializable' }`, throws when it cannot hold it, and reports a conflict as `Conflict`: PostgreSQL reports `40001` and `40P01`. `testAdapter` checks that two serializable transactions reading what the other writes never both commit.
- 353c2bf: A string field takes `unique: 'insensitive'`, and a unique index `mode: 'insensitive'`: `Alice` then clashes with `alice`, while each row keeps its case, and the `UNIQUE_VIOLATION` names the field (D-170). `postgres()` makes a unique index over `lower()`, which also serves an insensitive `equals`: run a migration after the upgrade to add it. `@ultimabase/testing` checks an adapter's case-insensitive keys.
- a7588c3: `viewer: true` on a relation to the user model filters by the signed-in user, in server code, access rules, GraphQL and REST; `false` keeps the other rows, and a caller with no user matches no row with `true` (D-189).
- 714d3bb: A virtual's `needs` takes a stored `one` relation, which `run` reads as its key, `{ id }`, with no extra query (D-184).

### Patch Changes

- 7530d07: `createMany` checks the rows its records connect in one count per target model, so thousands of rows with a `connect` no longer fail on PostgreSQL with "target lists can have at most 1664 entries".
- 1195207: A live row or list that selects a virtual field follows what its `run` or `runMany` read: a write to one of those rows sends again, with their new value, only the rows whose value changed (D-187).
- b1bc387: `signedInRun(run)` gives a function's `run` the signed-in `user`, typed, and refuses anyone else with `UNAUTHENTICATED`. password's signed-in functions use it: their message is now `This function needs a signed-in user.`
- aaf123c: A misspelt name in a virtual's `needs` fails to compile on the virtual's line, with the closest name suggested, and no longer turns `run`'s parameters into an implicit `any` (D-180).

## 0.2.0

### Minor Changes

- 2c3bf4e: A `one` relation read through `include` or `select` is typed `Target | null`, required relations included: it reads `null` when a read rule hides its target or the target is soft-deleted, which the type did not say. Code that reads such a relation now handles `null`, as in `message.author?.name`.
- fd1263e: A plugin's context gives `dependents`, the plugins that require it, and auth warns at start when no sign-in method requires it (D-164).

## 0.1.2

No changes in this release.

## 0.1.1

### Patch Changes

- The published starter starts: `ultimabase dev` runs `dist/serve.js`, and `@ultimabase/realtime`, which `@ultimabase/graphql` and `@ultimabase/rest` import, is a required peer the starter lists.

## 0.1.0

### Minor Changes

- 0e885c4: The first release: the kernel, its adapters, transports and plugins, the testing helpers and the starter.
