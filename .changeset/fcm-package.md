---
'@ultimabase/fcm': minor
---

`@ultimabase/fcm` sends push notifications to the devices a user signed in on, browsers, iOS and
Android, through Firebase Cloud Messaging. Each device belongs to a session: a sign-out, a
revocation or an expiry stops its notifications. `fcm.register`, `fcm.unregister` and `fcm.send`
take Firebase installation IDs, which replace FCM's deprecated registration tokens, and the plugin
has no dependency. `@ultimabase/fcm/testing` fakes a Firebase project, where a test reads each
message its devices received.
