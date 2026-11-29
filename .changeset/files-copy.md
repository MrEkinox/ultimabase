---
'@ultimabase/files': minor
---

`files.copy(id, { for, as })` stores a new file for a field from a stored file the caller reads,
pending until a write takes it, as an upload (D-416). The storage copies it when the field reads no
body, and the server runs the field's `check`, `inline` and `variants` otherwise. A custom storage
now implements `copy` and `get`. `files.refresh` reads a body with `storage.get`.
