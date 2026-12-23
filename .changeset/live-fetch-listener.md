---
'@ultimabase/live': patch
---

A `liveFetch` listener that throws no longer makes the stream reconnect for ever, nor keeps the other listeners from their result. Its error is reported as uncaught, as an event listener's is.
