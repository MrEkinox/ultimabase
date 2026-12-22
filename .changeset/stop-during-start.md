---
'ultimabase': patch
---

`app.stop()` called while `app.start()` runs waits for the start, then stops the application. It returned at once and left the application running.
