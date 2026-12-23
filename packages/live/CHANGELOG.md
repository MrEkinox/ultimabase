# @ultimabase/live

## 1.4.0

### Minor Changes

- 167641d: `useLiveSubscription` returns `previousData`, the last `data` received, as `useQuery` has one: a
  list that shows `data ?? previousData` keeps its rows on screen while those of new variables load,
  a search for example (D-472). `data` is still `undefined` meanwhile.
- bf627b5: An Apollo link above `ultimabaseLive()`, such as an `ErrorLink`, now sees a
  growth that the server refuses, as it sees the other failures of a live read
  (#481). The list keeps its rows, and `useLiveSubscription` still hands the
  `LiveError` to `error` and `onError`, once.

  If your `ErrorLink` shows subscription errors and an `onError` shows a refused
  `fetchMore` as well, remove the `onError`: the message would show twice.

### Patch Changes

- 1254d36: The packages accept the compatible versions of their dependencies (`"hono": "^4.13.28"`, where they asked for `4.13.28` alone): an application takes a security fix of `hono` or `ws` itself, with `yarn up -R hono` or `npm update hono`, without waiting for a release of UltimaBase. `pg` and `kysely` stay at the exact version `@ultimabase/postgres` is tested with.
- 684ab38: A `liveFetch` listener that throws no longer makes the stream reconnect for ever, nor keeps the other listeners from their result. Its error is reported as uncaught, as an event listener's is.

## 1.3.0

### Minor Changes

- 581f209: `useLiveSubscription` takes Apollo's `skipToken` in place of its options, as `useSubscription` does: `useLiveSubscription(Messages, id ? { variables: { chat: id } } : skipToken)` subscribes once `id` is known. A `skipToken` used to start the subscription without its variables. `@ultimabase/live` now needs `@apollo/client` 4.3 or later, the first whose `useSubscription` takes `skipToken`.

## 1.2.0

### Patch Changes

- e725655: The npm page shows an example of the package, checked against the repository's examples, and npm lists its keywords. The `ultimabase` page shows the repository's README.

## 1.1.0

No changes in this release.

## 1.0.0

### Patch Changes

- 4b2278d: `applyLive` stays fast when a message removes many rows from the front of a long list.
- 4b2278d: A live list out of step, grown past what a new read may ask, reads again at its first size instead of
  ending with an error.
- 4b2278d: The Apollo link evicts a live row from the cache once it turns null, deleted or unreadable, as it
  already did for a live list's gone rows.
- 4b2278d: `liveFetch` reconnects after a 429, once the `retry-after` the server sends has passed, then the usual backoff. Before, a live list refused for too many requests stopped for good with `TOO_MANY_ATTEMPTS`, though the server answers "try again later".

## 0.7.0

No changes in this release.

## 0.6.0

### Minor Changes

- a47bbc4: `useLiveSubscription` gives `fetchingMore`, true while a growth runs, and `fetchMore()` adds a page of the first page's size. A call during a growth is ignored, and a growth that fails goes to `error` and `onError` while the list goes on as it was. A message keeps the object of every row it did not change, so a row component in `memo` renders only the rows that did.

### Patch Changes

- a47bbc4: A storm of connections no longer fails. The server's connection queue holds 4096, and at most 8 connections open at once. A socket closed by a failure of the server now gets `1013`, which `graphql-ws` retries, where it got `4403`: `4403` now means refused, and only that. `liveFetch` reconnects at a random moment of its wait, so that clients cut together do not come back together.
- de9c1db: A live list resumed over Server-Sent Events no longer misses a change written while its connection was being cut. `liveFetch` resumes with the revision it last saw, as `Last-Event-ID`, and the server sends the window whole when that connection lost some of what it was written.

## 0.5.0

No changes in this release.

## 0.4.0

No changes in this release.

## 0.3.0

### Minor Changes

- 4cfa855: A live list's `first` is bounded by `maxLive` only, over GraphQL and REST; `maxTake` bounds page mode. A refusal past `maxLive` carries `details: { limit, rows }`, which `LiveError.details` exposes, and a `fetchMore` refused past it rejects while the list goes on following its window as it was (D-186).

## 0.2.0

No changes in this release.

## 0.1.2

No changes in this release.

## 0.1.1

No changes in this release.

## 0.1.0

No changes in this release.
