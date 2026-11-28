---
'@ultimabase/http': minor
'@ultimabase/files': patch
---

A `PublicError` with `LENGTH_REQUIRED`, `PAYLOAD_TOO_LARGE` or
`UNSUPPORTED_MEDIA_TYPE` answers 411, 413 or 415 from any route, instead of
400 (D-409, #360). A route that reads its own body throws them instead of
mapping them by hand. The files plugin's upload route answers as before.
