# @ultimabase/realtime

## 1.4.0

### Patch Changes

- 684ab38: When a user's row changes and a live query's rows stay the same, the server
  sends only the rows the user now reads otherwise, instead of every open list
  whole. A field such as "last seen" no longer sends anything.
- 684ab38: A nested list of a live read is sent again when a row changes only by a field that orders it and that the client does not select: it kept the old order. And a transport whose `send` throws now ends its own connection, instead of stopping every live read of the process.
- 684ab38: A live read no longer keeps showing what its caller lost the right to read, in four cases: a many-to-many link removed below the first relation of a read rule or a filter, as a member who leaves a team; a right removed while the connection opens; a right removed while a list is planned; and a right removed, or a write made, while a live function runs for the first time.
- 684ab38: A database lost while live results are computed no longer stops the server. A shared read that failed before another one it was awaited with left an unhandled rejection, which ends a Node process.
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

- 527f6a2: `f.count(() => Report, { from: 'reports' })` reads how many rows a view keeps, as the caller reads them (D-438). Without a filter in `.with({ relations })` it counts the rows its `many` reads, that `many`'s own filter included (D-441); with one, the rows the filter keeps. An `f.exists` takes no filter either, now, and reads then whether its `many` has a row; a `many` or `one` view still stops startup without one. `distinct: ['reporter']` counts the different values of those fields instead. A read gets an integer, never `null`; `where` takes it with the number operators and `orderBy` sorts by it, so a list can filter and sort on "3 reporters or more" without a column that hooks keep in sync. An exists now sorts too, `false` first.

  GraphQL serves it as `Int!` with `IntFilter` and `SortOrder`, and sorts an exists with `SortOrder`; REST takes it in `select`, `include`, `where` and `orderBy`, and OpenAPI types it `integer`. A live query sends the row again when its count changes.

  The adapter contract gains the count of a relation in a `where` and an `orderBy`, with its `distinct` keys; the conformance suite of `@ultimabase/testing` covers it.

- 581f209: A function's `run` receives `expires(at)`: its result stops holding at `at`, and a live function runs
  again then, though no write happened (#450). A live function's expiry now reruns that function alone,
  without building its caller and its connection's other live reads again.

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

### Patch Changes

- 853c4b0: A live read that reaches a model without `realtime()` names the field that reads it and says what
  to add: `Post.flaggedByMe reads Flag, which is not live: list realtime() in its use.`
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

### Minor Changes

- 95ce1d5: `realtimePlugin({ liveFunctions })` makes a plugin's query live by its owner name, as
  `liveFunctions: ['auth.viewer']`: a subscription to `viewer` sends the signed-in user again when a
  write changes them (D-362). REST's refusal of a plugin's query that is not live says to name it
  there.

### Patch Changes

- 4b2278d: A live list asked to read its whole window again several times before that read began reads it once: a slow read no longer queues one more full read of a large window for each missed flush or `resend()`.
- 1520a09: The kernel publishes each model operation, hook, virtual field and function on Node's tracing channels `ultimabase:operation`, `ultimabase:hook`, `ultimabase:virtual` and `ultimabase:function`, nested, and each error the server logs at error level on `ultimabase:error` with its correlation id. A tool such as an error tracker subscribes to them; without a subscriber, nothing is built.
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

- 1f34e7a: The editor hints of `realtimePlugin`'s options give the real defaults:
  `maxLive` 50 000 and `maxConnectionRows` 100 000, nested rows apart.
- 1f34e7a: An SSE resume checks its read and its user before it ends the stream still open for its token (D-154): another user's request, or another read, carrying that token starts afresh and leaves the list streaming and kept. The realtime API gains `sameUser(viewer, request)` for the transports.
- 1f34e7a: A connection that opens several live reads at once holds no more than
  `maxSubscriptions`: each is counted again once planned.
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

### Minor Changes

- a47bbc4: A live list costs what its readers see, whatever its length. `maxLive` is now 50 000 rows by default, where it was 1000, and `maxConnectionRows` 100 000, where it was 10 000. Nested rows no longer count toward `maxLive`: a nested list is bounded by its `take`. `fetchMore` past `maxLive` is no longer refused: it adds what fits, then `hasNextPage` is `false`. A connection past `maxConnectionRows` still refuses the growth.

  A write in a read's reach no longer sends the rows that did not change. The read still reads them again, and a page-mode read still resends its window.

### Patch Changes

- a47bbc4: A storm of connections no longer fails. The server's connection queue holds 4096, and at most 8 connections open at once. A socket closed by a failure of the server now gets `1013`, which `graphql-ws` retries, where it got `4403`: `4403` now means refused, and only that. `liveFetch` reconnects at a random moment of its wait, so that clients cut together do not come back together.
- 9d5dee3: A deleted row visits only the live lists that hold it or count their rows: a
  delete is faster when many follow lists of the same shape.
- f25bb39: Two flushes of live changes stay at least 50 ms apart even on a busy server, whose timers could ring a few milliseconds early and split changes the gather should have sent together.
- da11cfa: A live list of 120000 rows or more reads its window, and sends the rows its virtual fields changed, instead of failing.
- c5ddcbd: When the database's change feed reconnects, live reads no longer stop until every one of them was read again. The viewers read again 32 at a time, with the writes' messages in between. With 10 000 connected callers, a lost listening connection stopped every live read for up to 40 s.
- d6ec5d4: A live list no longer stays wrong for good after concurrent writes, with rows missing or out of order or `hasMore` false: it refills from the sort keys it holds, not from where its last row has moved to.
- 08ce21c: The `refresh` of live callers no longer holds every live read while all callers are built again. Each caller is built again `refresh` after it connected, then every `refresh`, and the callers due are built 32 at a time, with the writes' messages in between. With 10 000 connected callers, every live read stopped for about 10 s every 5 minutes.
- ed78183: A live list whose rule goes through a relation asks once per related row: a write of 1000 documents across 50 teams reaches 1000 lists 39 % sooner.
- bce3bbe: A live list no longer drops a row it may read when a write made it readable during a flush, and no longer reads the whole list again for it.
- 0ce209d: A write no longer visits every live read of a model when those reads filter on a text field: with 10 000 such reads, a write is told in 11 ms instead of 70 ms.
- 0a6de4d: A live read with a virtual field costs less for each row it holds: with 1000 subscribers on a list of 1000 rows, the last of them hears of a write 31 % sooner.
- 1644bb1: Subscribers whose virtual fields read the same thing share one statement during a change: 1000 subscribers on one list went from 1002 statements a write to 3, and the last of them hears 53 % sooner.
- 627ce40: During a storm of connections, a new visitor and a health probe no longer wait behind those
  arriving: the longest wait falls from about 28 s to about 6 s, at the same pace of openings.
- a47bbc4: A write costs its readers: it visits only the reads it can concern, and runs fewer statements. Subscribers of one row share its execution, a document is validated once, and a message is compressed only above 2 KB.
- 10a1c8c: A flush builds a refill's filter once for the live lists that share it: a
  delete on a list many follow is faster.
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

- efc5f10: A live list counts a nested `many` at the smaller of its `take` and its
  `size.max`: `images(first: 100)` on a `size: { max: 10 }` relation counts 10
  rows toward `maxLive`, not 100. A model's `ExposedModel` lists its bounded
  relations as `sizes`.
- Updated dependencies [20e2cc5]
- Updated dependencies [efc5f10]
- Updated dependencies [fa67fd3]
- Updated dependencies [3646c66]
- Updated dependencies [9e34dc6]
- Updated dependencies [05cc9ce]
  - ultimabase@0.5.0

## 0.4.0

### Minor Changes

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

### Patch Changes

- 9c6ca70: A connection asking for its `totalCount` alone reads no row: over GraphQL
  when neither `edges` nor `pageInfo` is selected, or with `first: 0`; over
  REST and live with `first=0&totalCount=true` (D-226).
- 9b491fb: A live read plans its rows' read once per caller, its read rules and `beforeFind` included, instead of on every write it follows, opens with one query of the fields it needs, and keeps each row as its sort keys alone (D-195). A write followed by 10 000 subscribers on one list of 25 rows sends its last message in about 155 ms instead of 260; a subscription to 1000 rows holds 163 KiB instead of 305, and 10 000 of them open in 28.5 s instead of 54.
- 9b491fb: A lost right re-checks only the live reads it may reach (D-196). A delete in the feed tells the stored `one` keys of each deleted row, and a write through a read rule's relation is judged by that level's own conditions: with 10 000 subscribers, a deleted member row or a user leaving a role costs 4 statements instead of 10 000 to 20 000, and the engine is done in under 190 ms instead of 3.6 to 7.4 s. The subscriber who loses rows hears of it after about 150 to 190 ms instead of 65 to 75.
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

- 760560a: A query function can return a page of a model (D-182): its output is `Model.paginated()`, at the root or in a `defineType` field, and `run` returns `Model.paginate({ where, orderBy }, { as })`. GraphQL serves the model's connection with its page arguments, REST answers as the model's list route, with flat parameters at the root and one JSON parameter named by the field's path in a type; `totalCount` is counted only when asked. A page cannot be live.
- 1195207: A live row or list that selects a virtual field follows what its `run` or `runMany` read: a write to one of those rows sends again, with their new value, only the rows whose value changed (D-187).
- 4cfa855: A live list's `first` is bounded by `maxLive` only, over GraphQL and REST; `maxTake` bounds page mode. A refusal past `maxLive` carries `details: { limit, rows }`, which `LiveError.details` exposes, and a `fetchMore` refused past it rejects while the list goes on following its window as it was (D-186).
- 3e2a684: A query or mutation sent over the GraphQL socket reads its caller again before it runs, as over HTTP; when it is another user, the socket closes with `4403`. `Viewer.identify()` reads a viewer's caller again (D-178).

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

### Minor Changes

- c0c5a21: `viewer.onClose(listener)` runs once a viewer closes, whatever closes it: its caller ended, the application stopped or `close()` was called. A plugin's own socket closes there.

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
