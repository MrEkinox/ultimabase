---
'@ultimabase/realtime': patch
---

A nested list of a live read is sent again when a row changes only by a field that orders it and that the client does not select: it kept the old order. And a transport whose `send` throws now ends its own connection, instead of stopping every live read of the process.
