---
'@ultimabase/http': patch
---

The server's middlewares are two named functions, `ultimabaseResponse` and
`ultimabaseRequest`, instead of eight anonymous ones, and a mounted `routes()`
no longer adds one that ran on every request: Sentry's Hono integration
showed about 13 spans named `<anonymous>` per request, it now shows two that
`ignoreSpans: [{ op: 'middleware', name: /^ultimabase/ }]` leaves out (D-451).
