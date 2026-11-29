---
'@ultimabase/files': minor
---

A file field's `transform` returns the file stored instead of the one sent: an image converted to
WebP, a text with its line ends fixed. It runs once the upload passed `maxSize`, `accept` and
`check`, which see the file sent, and before `inline` and `variants`, which see the stored one. The
returned type is detected again from its bytes; a `PublicError` it throws refuses the upload.
`files.copy` runs it toward a field that has one (D-420).
