# @ultimabase/rest

## 1.4.0

### Patch Changes

- 684ab38: Close the connections and live reads a client leaves behind:

  - A refused upgrade closes its socket, even when the client keeps its side
    open. Such sockets piled up, and `app.stop()` waited for them.
  - A client that leaves before its event stream opens no longer leaves a live
    read, its caller check and its response in memory.
  - A `HEAD` request that accepts `text/event-stream` opens no live read.
  - A resumed list whose caller lost its rights while the list grew opens
    afresh, instead of answering a stream that never sends anything.

- 684ab38: The OpenAPI document gives `connect`, `disconnect` and `set` the `ConnectInput { id }` REST takes. It announced any unique set of the target, which the server refuses. A list of a `defineType` a function returns is answered faster, and a nested write of more than about 120,000 rows no longer fails with a `RangeError`.
- 684ab38: A document or a request is refused when it reads more than twice `maxRows` rows, the one each connection reads past its page included. Nested `first: 0` and `first: 1` lists counted as nothing, or nearly, and a few hundred bytes of an anonymous caller held the server for seconds. Over REST, a virtual whose output is a `defineType` now counts the rows it holds toward `maxRows`, as over GraphQL.
- 684ab38: A virtual field whose output is a `defineType` sends what the type declares, as a function's output does. A model's row inside it went out as `run` returned it, with the fields its `access` hides and its relations.
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [b9faac6]
- Updated dependencies [684ab38]
- Updated dependencies [1254d36]
- Updated dependencies [1254d36]
- Updated dependencies [684ab38]
- Updated dependencies [e32a551]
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
  - @ultimabase/http@1.4.0
  - @ultimabase/realtime@1.4.0

## 1.3.0

### Minor Changes

- 6927cb2: `f.sum`, `f.avg`, `f.min` and `f.max` read an aggregate of a field of the rows a view keeps, as the caller reads them (D-440): `f.sum(() => Volume, { from: 'volumes', field: 'pages' })`. The field is one `Model.aggregate` takes: a number or a decimal for a sum and an average, also a string, an enum, a date, `id`, `createdAt` or `updatedAt` for a minimum and a maximum; a field with a read rule stops startup. Without a filter of its own, it reads the rows its `many` reads, that `many`'s filter included (D-441). A read gets the value, `null` with no row; `where` takes it with its type's operators and `orderBy` sorts by it, so a total no longer needs a column that hooks keep in sync.

  `f.count` and the aggregates take `readRule: false`, as `f.exists` does: they then count or aggregate the rows the target's read rule hides from the caller too, while `beforeFind` still applies.

  GraphQL serves an aggregate with its value's type, nullable, and that type's filter; REST takes it in `select`, `include`, `where` and `orderBy`, and OpenAPI types it. A live query sends the row again when its aggregate changes.

  The adapter contract gains an aggregate of a relation in a read, a `where` and an `orderBy`; the conformance suite of `@ultimabase/testing` covers it.

- 527f6a2: `f.count(() => Report, { from: 'reports' })` reads how many rows a view keeps, as the caller reads them (D-438). Without a filter in `.with({ relations })` it counts the rows its `many` reads, that `many`'s own filter included (D-441); with one, the rows the filter keeps. An `f.exists` takes no filter either, now, and reads then whether its `many` has a row; a `many` or `one` view still stops startup without one. `distinct: ['reporter']` counts the different values of those fields instead. A read gets an integer, never `null`; `where` takes it with the number operators and `orderBy` sorts by it, so a list can filter and sort on "3 reporters or more" without a column that hooks keep in sync. An exists now sorts too, `false` first.

  GraphQL serves it as `Int!` with `IntFilter` and `SortOrder`, and sorts an exists with `SortOrder`; REST takes it in `select`, `include`, `where` and `orderBy`, and OpenAPI types it `integer`. A live query sends the row again when its count changes.

  The adapter contract gains the count of a relation in a `where` and an `orderBy`, with its `distinct` keys; the conformance suite of `@ultimabase/testing` covers it.

### Patch Changes

- 9331864: `findUnique`, `update` and `delete`, and a nested `update` or `delete` of a `many` relation, take filters next to their unique target (D-437). The row must also match them, or it is not found: `findUnique` returns `null`, a write throws `NOT_FOUND`. The check holds under concurrent writes, so `update({ where: { id, status: 'pending' }, data: { status: 'accepted' } })` succeeds once.

  `upsert`, `connectOrCreate`, `cursor` and the transports still take the target alone; REST now refuses a nested `update` or `delete` whose `where` names more than one unique set, as GraphQL does.

- Updated dependencies [6927cb2]
- Updated dependencies [581f209]
- Updated dependencies [581f209]
- Updated dependencies [9331864]
- Updated dependencies [581f209]
- Updated dependencies [472467d]
- Updated dependencies [dcfa03b]
- Updated dependencies [472467d]
- Updated dependencies [aad3eeb]
- Updated dependencies [472467d]
- Updated dependencies [581f209]
- Updated dependencies [527f6a2]
- Updated dependencies [3d11c36]
- Updated dependencies [581f209]
- Updated dependencies [581f209]
- Updated dependencies [581f209]
- Updated dependencies [472467d]
  - ultimabase@1.3.0
  - @ultimabase/realtime@1.3.0
  - @ultimabase/http@1.3.0

## 1.2.0

### Patch Changes

- e725655: The npm page shows an example of the package, checked against the repository's examples, and npm lists its keywords. The `ultimabase` page shows the repository's README.
- Updated dependencies [e725655]
  - @ultimabase/http@1.2.0
  - @ultimabase/realtime@1.2.0
  - ultimabase@1.2.0

## 1.1.0

### Minor Changes

- 44fd95d: A query's `where` filters a single plugin field, a file field for instance, on its presence:
  `{ attachment: null }` or `{ attachment: { not: null } }` (D-404). GraphQL types it as
  `PresenceFilter`, and OpenAPI as the component of the same name.

### Patch Changes

- 853c4b0: A required `oneOf` is nullable in the GraphQL schema and the OpenAPI document, as a `one` is. A
  target the caller may not read makes it `null`, which the non-null type refused: one hidden target
  nulled the whole list with an `INTERNAL` error.

  ```graphql
  # Before
  type Pin {
  	target: PinTarget!
  }
  # After
  type Pin {
  	target: PinTarget
  }
  ```

  A generated client reads `target` as `PinTarget | null` and checks it before reading `kind`.

- Updated dependencies [4357de4]
- Updated dependencies [cdf3467]
- Updated dependencies [a3cccfd]
- Updated dependencies [251d2bd]
- Updated dependencies [251d2bd]
- Updated dependencies [3a9949f]
- Updated dependencies [3351dff]
- Updated dependencies [cbd484c]
- Updated dependencies [853c4b0]
- Updated dependencies [44fd95d]
- Updated dependencies [cdf3467]
- Updated dependencies [6d4666a]
- Updated dependencies [853c4b0]
- Updated dependencies [7e2d7d3]
- Updated dependencies [251d2bd]
- Updated dependencies [782d6e6]
  - @ultimabase/http@1.1.0
  - ultimabase@1.1.0
  - @ultimabase/realtime@1.1.0

## 1.0.0

### Patch Changes

- 95ce1d5: `realtimePlugin({ liveFunctions })` makes a plugin's query live by its owner name, as
  `liveFunctions: ['auth.viewer']`: a subscription to `viewer` sends the signed-in user again when a
  write changes them (D-362). REST's refusal of a plugin's query that is not live says to name it
  there.
- 4b2278d: A function's output counts against `maxRows` over REST as it does over GraphQL: one row for a
  model or a type, `take` rows for a list, its mutations included. A function returning a list no
  longer passes a `maxRows` lower than `take`.
- 4b2278d: A live read whose client leaves during its first read answers 499 again, without logging a server
  failure.
- 1520a09: The kernel publishes each model operation, hook, virtual field and function on Node's tracing channels `ultimabase:operation`, `ultimabase:hook`, `ultimabase:virtual` and `ultimabase:function`, nested, and each error the server logs at error level on `ultimabase:error` with its correlation id. A tool such as an error tracker subscribes to them; without a subscriber, nothing is built.
- Updated dependencies [20aec1b]
- Updated dependencies [b2aa312]
- Updated dependencies [94145f9]
- Updated dependencies [8f82820]
- Updated dependencies [1b9515a]
- Updated dependencies [4b2278d]
- Updated dependencies [458361b]
- Updated dependencies [4c9e506]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [95ce1d5]
- Updated dependencies [51f8f04]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [3099475]
- Updated dependencies [fd85be5]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [1520a09]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
  - ultimabase@1.0.0
  - @ultimabase/http@1.0.0
  - @ultimabase/realtime@1.0.0

## 0.7.0

### Minor Changes

- 1f34e7a: `GET /api/openapi.json` answers 404 in production, as GraphQL's introspection is closed there. `restPlugin({ openapi: true })` serves it anyway; `openapi: false` hides it everywhere.

### Patch Changes

- 1f34e7a: A function returning many rows of a model with a default virtual answers in time linear in its rows: 20,000 rows took 1.5 s, now 0.12 s. Each model's default row shape is built once.
- 1f34e7a: A live list paginated as a list shapes each row it sends once, not twice, and reads no page info it does not send.
- 1f34e7a: An SSE resume checks its read and its user before it ends the stream still open for its token (D-154): another user's request, or another read, carrying that token starts afresh and leaves the list streaming and kept. The realtime API gains `sameUser(viewer, request)` for the transports.
- 1f34e7a: A write nested more than 32 levels deep is refused with `INVALID_QUERY` at its 33rd level, for every caller, instead of running out of stack over REST and GraphQL (D-350).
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
  - @ultimabase/http@0.7.0
  - @ultimabase/realtime@0.7.0

## 0.6.0

### Patch Changes

- dcfc0e6: A live list kept for a resume holds no more than its window costs: past
  that, its resume gets the window whole.
- bdc5af7: A live list over Server-Sent Events, kept 10 seconds for a resume once its client left, no longer holds the client's closed connection and its gzip stream: about 43 KiB a list until then.
- de9c1db: A live list resumed over Server-Sent Events no longer misses a change written while its connection was being cut. `liveFetch` resumes with the revision it last saw, as `Last-Event-ID`, and the server sends the window whole when that connection lost some of what it was written.
- 6791d1d: A gzipped live read over Server-Sent Events keeps a smaller compressor: about a third less memory a stream (430 to 286 KiB with 2 000 streams open) and a sixth to a quarter less CPU for the server, for 1 to 2 % more bytes an event.
- Updated dependencies [e97378e]
- Updated dependencies [778bbbc]
- Updated dependencies [a47bbc4]
- Updated dependencies [2bccedd]
- Updated dependencies [f808da8]
- Updated dependencies [a47bbc4]
- Updated dependencies [7c20553]
- Updated dependencies [2f1baf1]
- Updated dependencies [9d5dee3]
- Updated dependencies [945b1b3]
- Updated dependencies [4ff9d42]
- Updated dependencies [f25bb39]
- Updated dependencies [41b5dca]
- Updated dependencies [3d7f654]
- Updated dependencies [703ed93]
- Updated dependencies [76509c3]
- Updated dependencies [a6394ba]
- Updated dependencies [41b5dca]
- Updated dependencies [41b5dca]
- Updated dependencies [ce7e68f]
- Updated dependencies [da11cfa]
- Updated dependencies [c5ddcbd]
- Updated dependencies [d6ec5d4]
- Updated dependencies [08ce21c]
- Updated dependencies [ed78183]
- Updated dependencies [bce3bbe]
- Updated dependencies [0ce209d]
- Updated dependencies [0a6de4d]
- Updated dependencies [1644bb1]
- Updated dependencies [dfa430e]
- Updated dependencies [12edcfd]
- Updated dependencies [a479bca]
- Updated dependencies [627ce40]
- Updated dependencies [a47bbc4]
- Updated dependencies [10a1c8c]
- Updated dependencies [0102aa8]
- Updated dependencies [7a8d0d8]
- Updated dependencies [e3d051f]
- Updated dependencies [6140b2b]
- Updated dependencies [0699e37]
  - ultimabase@0.6.0
  - @ultimabase/realtime@0.6.0
  - @ultimabase/http@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [20e2cc5]
- Updated dependencies [efc5f10]
- Updated dependencies [fa67fd3]
- Updated dependencies [3646c66]
- Updated dependencies [9e34dc6]
- Updated dependencies [05cc9ce]
  - ultimabase@0.5.0
  - @ultimabase/realtime@0.5.0
  - @ultimabase/http@0.5.0

## 0.4.0

### Minor Changes

- 4c2d462: Every field builder and `defineFunction` take `deprecated`, a non-empty
  string that says why clients should stop using it and what replaces it.
  GraphQL shows `@deprecated(reason:)` on the field in the model's types and
  inputs, on a virtual field and on a function's field; OpenAPI shows
  `deprecated: true` with the reason ending the description. Only a field a
  create may leave out is deprecated: on a required one, `deprecated` fails to
  compile and stops the start (D-216).
- 783fc4b: `f.exists(target, { from })` declares a read-only boolean: whether the view
  of that `many`, filtered in `.with({ relations })`, keeps a row for the
  caller. `select` and `include` take `true`, and `where` takes `true` or
  `false`; it sorts nothing, is not counted and is not written. GraphQL reads a
  `Boolean!` and filters on a `Boolean`; REST and OpenAPI read and filter a
  `boolean` (D-246).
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

### Patch Changes

- 9c6ca70: A connection asking for its `totalCount` alone reads no row: over GraphQL
  when neither `edges` nor `pageInfo` is selected, or with `first: 0`; over
  REST and live with `first=0&totalCount=true` (D-226).
- f38d1fb: A filter nests at most 32 levels: deeper, it answers `BAD_USER_INPUT` instead of running out of stack with `INTERNAL` (D-228).
- 8d4b29f: A function's returned row keeps the virtual fields `run` returned, over GraphQL and REST as from server code; only the ones it left out are computed (D-109).
- 60cc9cf: A live read whose client stops reading drops every message until the client
  drains, then sends its state once: a row or a value no longer goes past the
  full buffer, and a drain is waited for once (D-154). Over REST, a `where`
  key `__proto__` is refused as an unknown key instead of losing the filter,
  and `DELETE` answers the row without its virtuals, as GraphQL's
  `DeletedPost`, with a `DeletedPost` schema in the OpenAPI document (D-107).
- Updated dependencies [67d5152]
- Updated dependencies [9c6ca70]
- Updated dependencies [4c2d462]
- Updated dependencies [7accc26]
- Updated dependencies [783fc4b]
- Updated dependencies [f38d1fb]
- Updated dependencies [8dca2cf]
- Updated dependencies [4fba06b]
- Updated dependencies [4e1a966]
- Updated dependencies [6e7d759]
- Updated dependencies [e4c1252]
- Updated dependencies [11b7633]
- Updated dependencies [6f37f70]
- Updated dependencies [9b491fb]
- Updated dependencies [9b491fb]
- Updated dependencies [9cebf63]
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
  - @ultimabase/http@0.4.0
  - @ultimabase/realtime@0.4.0

## 0.3.0

### Minor Changes

- 760560a: A query function can return a page of a model (D-182): its output is `Model.paginated()`, at the root or in a `defineType` field, and `run` returns `Model.paginate({ where, orderBy }, { as })`. GraphQL serves the model's connection with its page arguments, REST answers as the model's list route, with flat parameters at the root and one JSON parameter named by the field's path in a type; `totalCount` is counted only when asked. A page cannot be live.
- a7588c3: `viewer: true` on a relation to the user model filters by the signed-in user, in server code, access rules, GraphQL and REST; `false` keeps the other rows, and a caller with no user matches no row with `true` (D-189).

### Patch Changes

- 4cfa855: A live list's `first` is bounded by `maxLive` only, over GraphQL and REST; `maxTake` bounds page mode. A refusal past `maxLive` carries `details: { limit, rows }`, which `LiveError.details` exposes, and a `fetchMore` refused past it rejects while the list goes on following its window as it was (D-186).
- Updated dependencies [41cfff6]
- Updated dependencies [7530d07]
- Updated dependencies [6e8ebf6]
- Updated dependencies [760560a]
- Updated dependencies [21b52bc]
- Updated dependencies [134d951]
- Updated dependencies [1195207]
- Updated dependencies [4cfa855]
- Updated dependencies [bc4d6de]
- Updated dependencies [9cd2dd4]
- Updated dependencies [f33c16f]
- Updated dependencies [b06627c]
- Updated dependencies [8ce42f6]
- Updated dependencies [b1bc387]
- Updated dependencies [3e2a684]
- Updated dependencies [353c2bf]
- Updated dependencies [2eb7b9d]
- Updated dependencies [a7588c3]
- Updated dependencies [aaf123c]
- Updated dependencies [714d3bb]
  - ultimabase@0.3.0
  - @ultimabase/realtime@0.3.0
  - @ultimabase/http@0.3.0

## 0.2.0

### Patch Changes

- Updated dependencies [2c3bf4e]
- Updated dependencies [fd1263e]
- Updated dependencies [c0c5a21]
  - ultimabase@0.2.0
  - @ultimabase/realtime@0.2.0
  - @ultimabase/http@0.2.0

## 0.1.2

### Patch Changes

- @ultimabase/http@0.1.2
  - @ultimabase/realtime@0.1.2
  - ultimabase@0.1.2

## 0.1.1

### Patch Changes

- The published starter starts: `ultimabase dev` runs `dist/serve.js`, and `@ultimabase/realtime`, which `@ultimabase/graphql` and `@ultimabase/rest` import, is a required peer the starter lists.
- Updated dependencies
  - ultimabase@0.1.1
  - @ultimabase/http@0.1.1
  - @ultimabase/realtime@0.1.1

## 0.1.0

### Minor Changes

- 0e885c4: The first release: the kernel, its adapters, transports and plugins, the testing helpers and the starter.

### Patch Changes

- Updated dependencies [0e885c4]
  - @ultimabase/http@0.1.0
  - @ultimabase/realtime@0.1.0
  - ultimabase@0.1.0
