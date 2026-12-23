---
'ultimabase': patch
'@ultimabase/files': patch
'@ultimabase/graphql': patch
'@ultimabase/http': patch
'@ultimabase/jobs': patch
'@ultimabase/live': patch
'@ultimabase/password': patch
'@ultimabase/postgres': patch
'@ultimabase/revenuecat': patch
---

The packages accept the compatible versions of their dependencies (`"hono": "^4.13.28"`, where they asked for `4.13.28` alone): an application takes a security fix of `hono` or `ws` itself, with `yarn up -R hono` or `npm update hono`, without waiting for a release of UltimaBase. `pg` and `kysely` stay at the exact version `@ultimabase/postgres` is tested with.
