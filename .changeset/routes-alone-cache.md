---
'@ultimabase/http': patch
---

`routes()` used alone, as in `routes().request('/notes')`, builds the application that holds the anonymous caller once instead of on each request, and again only when a route or an error handler is added: a request costs about 0.03 ms instead of 0.26 ms with 40 routes.
