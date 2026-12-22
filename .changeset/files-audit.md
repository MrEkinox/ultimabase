---
'@ultimabase/files': patch
---

A `HEAD` request on a file of `diskFiles()` left the file open: anyone could
use up the server's file descriptors. It is closed now.

Also fixed:

- `accept` takes the Ogg files recorded in Opus with `audio/ogg`, a TIFF of
  more than 4 KB with `image/tiff`, and an SVG that starts with an XML prolog
  with `image/svg+xml`, which is still served as a download.
- One object the storage refuses to delete no longer stops the sweep of the
  files released after it.
- `files.refresh` leaves no variant of a file whose row a transaction deletes
  meanwhile.
- In the browser client, an upload aborted while it reads the answer rejects
  with the signal's reason, not `INTERNAL`; and an error `headers()` throws
  comes out as it is, not as `NETWORK`.
- Signing the private URLs of `s3()` takes 17 µs each, not 117 µs.
