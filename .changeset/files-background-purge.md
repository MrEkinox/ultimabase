---
'@ultimabase/files': patch
---

A write that replaces or deletes files answers at its commit; the storage deletes them in the background right after (D-501). It waited for the storage: 200 posts deleted one after the other, with a storage that answers in 20 ms, took 4.4 s, and take 0.15 s. `app.stop()` waits for the deletions under way. A test that reads the storage right after such a write now waits for it, as with `vi.waitFor`.
