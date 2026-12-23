# @ultimabase/http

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

- 1254d36: The packages accept the compatible versions of their dependencies (`"hono": "^4.13.28"`, where they asked for `4.13.28` alone): an application takes a security fix of `hono` or `ws` itself, with `yarn up -R hono` or `npm update hono`, without waiting for a release of UltimaBase. `pg` and `kysely` stay at the exact version `@ultimabase/postgres` is tested with.
- e32a551: `hono` is 4.13.28, which fixes three ways to harm a server:

  - A body sent in one-byte chunks took hundreds of times its size in memory,
    within `bodyLimit` (GHSA-39q9-qp46-w8xg).
  - `validate('form', schema)` skipped the schema when the `Content-Type` was
    written unusually, as with a trailing `;`: the route read `{}`, when the
    schema accepts it (GHSA-92p4-j3wq-jmqx, GHSA-j3r2-rrfw-mq2r).
  - A `HEAD` on a route of yours that streams its answer left the stream open
    (GHSA-mw99-gmf7-9h45). Live reads and files were not concerned.

  A form whose `Content-Type` names two media types is now refused with a 400.

- 684ab38: - `caller.user` is frozen all the way down: a route that changed a `json` field
  of it changed what the next requests of the same session read.
  - A connection of the server's own that is reset while its client leaves is
    logged as the error it is, not as the client leaving.
  - An `orderBy` with more than 100,000 entries is answered as any other, not by
    an internal error.
- 684ab38: An event stream whose handler was still working when the maintenance began
  stayed open through it, and sent the rows of the migration. It ends with the
  others now.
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

### Patch Changes

- dcfa03b: The server's middlewares are two named functions, `ultimabaseResponse` and
  `ultimabaseRequest`, instead of eight anonymous ones, and a mounted `routes()`
  no longer adds one that ran on every request: Sentry's Hono integration
  showed about 13 spans named `<anonymous>` per request, it now shows two that
  `ignoreSpans: [{ op: 'middleware', name: /^ultimabase/ }]` leaves out (D-451).
- 472467d: A json field whose schema's JSON Schema export fails, as zod's does for one `id` given to two schemas, is still served as `JSON`, and startup now warns with the reason: `Audit.details: Duplicate schema id "Role" detected during JSON Schema conversion. … Its transports serve it as JSON.` A schema without an export stays `JSON` without a word. A schema's export error no longer ends with two periods.
- 3d11c36: `routes()` used alone, as in `routes().request('/notes')`, builds the application that holds the anonymous caller once instead of on each request, and again only when a route or an error handler is added: a request costs about 0.03 ms instead of 0.26 ms with 40 routes.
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

- 4357de4: `httpPlugin({ addressHeader })` reads the client's address in the header its platform sets, as
  `do-connecting-ip` on DigitalOcean App Platform, where `X-Forwarded-For` holds the platform's own
  address (D-405). password's limit of 100 failed sign-ins per address no longer counts a local or
  private address, which every client shares behind a proxy the server does not read.

  http reads a link-local IPv4 address (169.254.0.0/16) as nearby, as it did an IPv6 one: its rate limit
  does not count it, and a request through a proxy from it logs the warning.

- 853c4b0: A `PublicError` with `LENGTH_REQUIRED`, `PAYLOAD_TOO_LARGE` or
  `UNSUPPORTED_MEDIA_TYPE` answers 411, 413 or 415 from any route, instead of
  400 (D-409, #360). A route that reads its own body throws them instead of
  mapping them by hand. The files plugin's upload route answers as before.

### Patch Changes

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

- 20aec1b: The application's code logs with the application's logger, its lines named `app` (D-364): a function's `run` receives `logger`, bound to `{ function: name }`; each hook receives `logger`; a route reads `c.var.logger`; a job's `run` receives `logger`, bound to `{ job: name, run: id }`.
- 4b2278d: The maintenance ends the open event streams as it begins: a live list's
  stream no longer goes on serving changes during maintenance. The HTTP plugin's
  new `plugins.http.closeStreams()` ends every `text/event-stream` answer.

### Patch Changes

- 458361b: `hono` 4.13.16 fixes its advisories: a `multipart/form-data` body with an extra parameter, as `charset`, is now validated as a form, and wildcard middleware now runs for every route the default router matches.
- 4c9e506: `@hono/node-server` 2.1.6 fixes two advisories: a connection reset during a WebSocket upgrade no longer crashes the process, and a backslash in a request's path no longer passes a reverse proxy's path rules as a separator.
- 4b2278d: A request still running when `stop` begins is answered before any plugin stops: an upload, or a sign-up that sends its welcome email, no longer fails because the plugin it uses stopped first. Live streams and WebSockets still end with their plugin's `stop`, and the whole stop still takes 10 seconds at most (D-395).
- 4b2278d: A route that fails on its own while its client leaves answers `500` and is logged again; only the
  client leaving, its body read cut, gives `499`.
- 4b2278d: A request whose headers end once the stop began answers 503 and closes its connection, as `/ready` does: it ran after the plugins it used had stopped. An upgrade is refused the same way, and one whose gate runs when the stop begins is taken before its plugin stops.
- 4b2278d: An idle connection is kept 65 s, past a load balancer's 60 s, which no longer answers `502` on a connection the server just closed. A request's body arrives within 120 s, not 300, and a socket quiet for 120 s is closed. A connection that turns idle once the stop began is closed at once, rather than holding the stop.
- 4b2278d: An upgrade whose `Host` header holds a path or a query, such as `localhost/admin?`, is refused with 400: it picked the plugin of that path, whatever path the request named.
- 4b2278d: During maintenance, `PUT /_ultimabase/maintenance` passes the gate with the
  master key or the maintenance key only: an application route matching that
  path no longer runs for an anonymous caller. The HTTP plugin refuses to start
  when an application route answers a plugin's path under `/_ultimabase/`.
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

- 1f34e7a: An `X-Forwarded-For` entry with the port a proxy appended counts as its address: `203.0.113.7:5678` is `203.0.113.7`, `[2001:db8::1]:443` is `2001:db8::1`. Such an entry counted as the proxy's connection, so every client behind it shared one rate limit: 50 requests from one client over a limit of 2 were refused 0 times, now 48.
- 1f34e7a: A client that has not sent all its headers 10 s after it connected is disconnected, instead of 60 s: a slow client holds a socket for less time.
- 1f34e7a: Over the rate limit, an address that sent a wrong master key has its next master-key requests refused until the window ends, without checking or logging each key: 50 guesses past the limit wrote 51 warnings, now 4.
- 1f34e7a: A preflight's answer says `access-control-max-age: 600`: a browser keeps it 10 minutes instead of 5 seconds, its default, and stops sending a preflight before almost every call from another origin.
- 1f34e7a: A request and an upgrade through a proxy, with `proxies` unset, warn once in all, as D-116 says; each warned once.
- 1f34e7a: Over a GraphQL WebSocket, `signUp`, `signIn` and `changePassword` are refused with `BAD_REQUEST` before anything is written: a sign-up no longer creates its user, nor a password change its password, then fails at the cookie. `client.cookies.settable` says whether a cookie can be set, and auth's API gives `needsCookies(client)` to refuse the same way.
- 1f34e7a: An upgrade whose host holds credentials, as `Host: a@b`, is refused with a 400; it ended the server process.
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

- 2f1baf1: A database the server cannot use answers `UNAVAILABLE`, not `INTERNAL` (D-335): every pool connection stayed busy, or the server cannot be reached. REST answers it with 503 and `Retry-After: 1`. GraphQL, as for every error, answers HTTP 200 with the code in `errors[].extensions.code` and `extensions.details.retryAfter`: a client that retries from the HTTP status reads the code instead. The reason is logged at `error`. `UNAVAILABLE` is now a kernel code.

### Patch Changes

- a47bbc4: A storm of connections no longer fails. The server's connection queue holds 4096, and at most 8 connections open at once. A socket closed by a failure of the server now gets `1013`, which `graphql-ws` retries, where it got `4403`: `4403` now means refused, and only that. `liveFetch` reconnects at a random moment of its wait, so that clients cut together do not come back together.
- 3d7f654: A request costs up to 18 % less CPU: the server keeps its light response through CORS, the body limit and its headers. `Access-Control-Allow-Credentials` goes out only with an allowed origin, and a route's own `Vary` is kept.
- dfa430e: On Linux, a server takes connections 16 times faster when it is busy: with 2000 clients, the slowest
  one waits about 2.5 s instead of about 18 s, and a health probe under 1 s instead of over 5 s.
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

- 7accc26: Each plugin declares the codes its errors carry in its types' `errors`, and `ultimabase` exports `ErrorCodeOf<typeof app>`: the kernel's codes and those of each plugin the application lists, for a client to type its messages against (D-206). A GraphQL document the schema refuses, as an unknown field, now carries `extensions.code: 'BAD_USER_INPUT'`, as REST's refused query.
- 4e1a966: `httpPlugin` answers `GET /health` and `GET /ready`, before every route.
  `/ready` answers 503 until every plugin started, once the stop began, and
  while a check a plugin added with `plugins.http.ready(check)` fails. On
  `stop`, the server keeps serving for `drain` milliseconds, 5000 in
  production, before the plugins stop. Plugins get two hooks: `started`, once
  every plugin started, and `stopping`, before any plugin stops (D-204).
  Until every plugin started, every other request and upgrade answers 503
  `UNAVAILABLE`, Master's too (D-207).
- e4c1252: `httpPlugin()` limits each client address to 600 requests and upgrades a
  minute, answering 429 `TOO_MANY_ATTEMPTS` with `Retry-After` past it, before
  any session is read (D-218). `rateLimit: { requests, window }` changes the
  limit and `rateLimit: false` turns it off. An IPv6 address counts by its /64;
  a local or private address is never counted; the master key passes.
- 9cebf63: New package, `@ultimabase/maintenance`: `maintenancePlugin()` answers 503
  `MAINTENANCE`, with `Retry-After`, to every request and WebSocket upgrade
  but Master's, and closes the open sockets with 1012, while the maintenance
  is on. `PUT /_ultimabase/maintenance { enabled }`, with the master key or
  the `key` option sent in `x-ultimabase-maintenance-key`, turns it on and
  off, and so do `plugins.maintenance.lock()` and `unlock()`; every server
  follows the stored state, or `initial` while none is stored, and a start
  that cannot read it fails (D-207). `/health` and `/ready` are left
  alone. Plugins add their own gates with `plugins.http.gate(gate)`, run on
  each request past CORS and on each upgrade (D-205).

### Patch Changes

- 9c6ca70: A connection asking for its `totalCount` alone reads no row: over GraphQL
  when neither `edges` nor `pageInfo` is selected, or with `first: 0`; over
  REST and live with `first=0&totalCount=true` (D-226).
- 4fba06b: Each operation sent over a GraphQL WebSocket counts as a request of its
  address: over the limit it fails with `TOO_MANY_ATTEMPTS` and
  `details.retryAfter`, and the socket stays open. `Upgrade` gains `limit()`,
  which counts one more request for a plugin's own socket (D-230). A live
  function's subscription is refused past `maxRows`, as its query over HTTP
  (D-229). A value graphql-js cannot send, as an `Int` above 2³¹, is an
  `INTERNAL` error, logged with its `correlationId`, instead of
  `BAD_USER_INPUT` (D-106).
- 6e7d759: A WebSocket or a form from the server's own host over HTTPS, as a proxy
  serving HTTPS forwards it, is the server's own origin, not refused unless
  `cors` lists it. The start refuses a `bodyLimit` that is not a whole number
  of bytes above 0, as `NaN`, which lifted the limit, and a `drain` that is
  not a whole number of milliseconds.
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

- b06627c: Outside production, `POST /_ultimabase/reset` with the master key empties every model's rows and keeps the tables, for end-to-end tests; an adapter gains a required `empty()`, which the contract suite checks (D-188).
- 2eb7b9d: `httpPlugin({ upgrade })` refuses WebSocket upgrades with a response, as
  during maintenance, and `closeUpgrades({ code, reason })` closes the sockets
  open: GraphQL's with that code, those of a plugin without `close` cut (D-166).

### Patch Changes

- 8ce42f6: `transaction(run, { isolation: 'serializable' })` runs a serializable transaction, and runs `run` again when the database aborts it for a conflict with another, after a random wait that grows with each attempt, 10 attempts at most (D-183); the tenth conflict fails with the new code `CONFLICT`, status 409 over HTTP (D-179). An adapter's `begin` takes `{ isolation: 'serializable' }`, throws when it cannot hold it, and reports a conflict as `Conflict`: PostgreSQL reports `40001` and `40P01`. `testAdapter` checks that two serializable transactions reading what the other writes never both commit.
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
