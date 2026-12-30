---
'@ultimabase/auth': minor
---

`openSession(user)` of the new `@ultimabase/auth/testing` opens a session for a
user a test created, without signing in, and returns `{ caller, token }`:
`caller` for `{ as }`, `token` for a request or a WebSocket. A test of what
needs a session, as registering a device with `@ultimabase/fcm`, no longer
signs its users up through a transport.
