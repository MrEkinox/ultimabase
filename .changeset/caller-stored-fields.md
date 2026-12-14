---
'@ultimabase/auth': patch
---

The caller's user, and the `user` that `onSignIn` receives, are read with their stored fields only, as their type says. A default virtual of the user model ran on every caller built from a session, and the models it read joined the caller's recording: a write to one of them rebuilt every signed-in caller and restarted their live queries.
