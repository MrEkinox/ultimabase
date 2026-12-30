# @ultimabase/sentry

## 1.4.0

### Patch Changes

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

- 472467d: A `PublicError` the server answers, as the HTTP plugin's `ACCESS_DENIED` for a form from another origin, no longer becomes an unhandled Sentry issue when Sentry's Hono integration catches it after the request. A `PublicError` the server logs, as one a commit hook threw, or one the application captures itself stays an issue.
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

- 853c4b0: The spans stay nested whatever the lockfile holds: the plugin reads Sentry's store through the
  `@sentry/core` the application's `@sentry/node` loads, and no longer depends on `@sentry/core`
  itself. An upgrade of `@sentry/node` left the plugin's own copy behind and made the spans flat,
  with a warning asking to deduplicate `@sentry/core` (#387). `yarn dedupe @sentry/core` or a
  `resolutions` entry added for it can go.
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

- 1520a09: `@ultimabase/sentry` reads the kernel's tracing channels into the Sentry client the application initialized: each model operation, hook, virtual field and function is a span of its request's trace, nested, and each error the server masks is an issue tagged with its correlation id. A `NOT_FOUND` or a refused input marks its span failed and makes no issue.

### Patch Changes

- 4b2278d: Outside a trace, such as in a job or a timer, a span the application starts inside a function, hook or query is sent again: the plugin no longer makes its own unsampled span the active one. Errors-only setups also stop cloning a Sentry scope for each operation and hook.
- 4b2278d: An error the plugin cannot read no longer ends the process: its span's `error.type` is `unknown`, and an error Sentry fails to capture is skipped.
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
