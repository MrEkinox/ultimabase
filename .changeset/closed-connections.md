---
'@ultimabase/http': patch
'@ultimabase/rest': patch
---

Close the connections and live reads a client leaves behind:

- A refused upgrade closes its socket, even when the client keeps its side
  open. Such sockets piled up, and `app.stop()` waited for them.
- A client that leaves before its event stream opens no longer leaves a live
  read, its caller check and its response in memory.
- A `HEAD` request that accepts `text/event-stream` opens no live read.
- A resumed list whose caller lost its rights while the list grew opens
  afresh, instead of answering a stream that never sends anything.
