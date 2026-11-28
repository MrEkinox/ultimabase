---
'@ultimabase/sentry': patch
---

The spans stay nested whatever the lockfile holds: the plugin reads Sentry's store through the
`@sentry/core` the application's `@sentry/node` loads, and no longer depends on `@sentry/core`
itself. An upgrade of `@sentry/node` left the plugin's own copy behind and made the spans flat,
with a warning asking to deduplicate `@sentry/core` (#387). `yarn dedupe @sentry/core` or a
`resolutions` entry added for it can go.
