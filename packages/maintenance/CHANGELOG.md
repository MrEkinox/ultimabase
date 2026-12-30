# @ultimabase/maintenance

## 1.4.0

### Patch Changes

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

## 1.3.0

### Patch Changes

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
  - @ultimabase/http@1.3.0

## 1.2.0

### Patch Changes

- e725655: The npm page shows an example of the package, checked against the repository's examples, and npm lists its keywords. The `ultimabase` page shows the repository's README.
- Updated dependencies [e725655]
  - @ultimabase/http@1.2.0
  - ultimabase@1.2.0

## 1.1.0

### Patch Changes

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
- Updated dependencies [7e2d7d3]
- Updated dependencies [251d2bd]
- Updated dependencies [782d6e6]
  - @ultimabase/http@1.1.0
  - ultimabase@1.1.0

## 1.0.0

### Patch Changes

- 4b2278d: The maintenance's `retryAfter` is a day at most: a longer one refuses the
  start, as a client told to wait longer would not come back.
- 4b2278d: The maintenance ends the open event streams as it begins: a live list's
  stream no longer goes on serving changes during maintenance. The HTTP plugin's
  new `plugins.http.closeStreams()` ends every `text/event-stream` answer.
- 4b2278d: During maintenance, `PUT /_ultimabase/maintenance` passes the gate with the
  master key or the maintenance key only: an application route matching that
  path no longer runs for an anonymous caller. The HTTP plugin refuses to start
  when an application route answers a plugin's path under `/_ultimabase/`.
- 4b2278d: `lock()` and `unlock()` read the state back once stored. A server whose switch was answered after
  another server's later switch now follows the later one, instead of staying locked, or unlocked,
  against the stored state.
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
- Updated dependencies [51f8f04]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [3099475]
- Updated dependencies [fd85be5]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [1520a09]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
  - ultimabase@1.0.0
  - @ultimabase/http@1.0.0

## 0.7.0

### Patch Changes

- 1f34e7a: `lock()` and `unlock()` leave the server in the state they stored, even when a read of the state began while they wrote it.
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

## 0.6.0

### Patch Changes

- Updated dependencies [e97378e]
- Updated dependencies [778bbbc]
- Updated dependencies [2bccedd]
- Updated dependencies [f808da8]
- Updated dependencies [a47bbc4]
- Updated dependencies [7c20553]
- Updated dependencies [2f1baf1]
- Updated dependencies [945b1b3]
- Updated dependencies [4ff9d42]
- Updated dependencies [41b5dca]
- Updated dependencies [3d7f654]
- Updated dependencies [703ed93]
- Updated dependencies [76509c3]
- Updated dependencies [a6394ba]
- Updated dependencies [41b5dca]
- Updated dependencies [41b5dca]
- Updated dependencies [ce7e68f]
- Updated dependencies [d6ec5d4]
- Updated dependencies [0a6de4d]
- Updated dependencies [1644bb1]
- Updated dependencies [dfa430e]
- Updated dependencies [12edcfd]
- Updated dependencies [a479bca]
- Updated dependencies [0102aa8]
- Updated dependencies [7a8d0d8]
- Updated dependencies [e3d051f]
- Updated dependencies [6140b2b]
- Updated dependencies [0699e37]
  - ultimabase@0.6.0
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
  - @ultimabase/http@0.5.0

## 0.4.0

### Minor Changes

- 7accc26: Each plugin declares the codes its errors carry in its types' `errors`, and `ultimabase` exports `ErrorCodeOf<typeof app>`: the kernel's codes and those of each plugin the application lists, for a client to type its messages against (D-206). A GraphQL document the schema refuses, as an unknown field, now carries `extensions.code: 'BAD_USER_INPUT'`, as REST's refused query.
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

- e52f4cc: A server no longer stays in maintenance when the read of an earlier switch
  answers after the read of a later one: a read or write that ends after a
  later one has no effect. A `GET` or any method but `PUT` on
  `/_ultimabase/maintenance` meets the 503 during the maintenance, as every
  other request. `retryAfter` must be a positive number of milliseconds: `NaN`,
  `0`, a negative number or `Infinity` refuses the start (D-222).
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
