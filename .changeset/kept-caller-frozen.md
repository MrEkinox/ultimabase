---
'@ultimabase/auth': patch
'@ultimabase/http': patch
---

- `caller.user` is frozen all the way down: a route that changed a `json` field
  of it changed what the next requests of the same session read.
- A connection of the server's own that is reset while its client leaves is
  logged as the error it is, not as the client leaving.
- An `orderBy` with more than 100,000 entries is answered as any other, not by
  an internal error.
