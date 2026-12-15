---
'@ultimabase/sentry': patch
---

A `PublicError` the server answers, as the HTTP plugin's `ACCESS_DENIED` for a form from another origin, no longer becomes an unhandled Sentry issue when Sentry's Hono integration catches it after the request. A `PublicError` the server logs, as one a commit hook threw, or one the application captures itself stays an issue.
