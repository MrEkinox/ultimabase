---
'@ultimabase/sentry': patch
---

A `PublicError` the server answers, as the HTTP plugin's `ACCESS_DENIED` for a form from another origin, no longer becomes an unhandled Sentry issue when Sentry's Hono integration catches it after the request. An issue comes only from an error the server logs, as the documentation says, a `PublicError` a commit hook threw included.
