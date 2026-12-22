---
'@ultimabase/auth': patch
'@ultimabase/password': patch
---

`User.revokeSessions` throws `NOT_FOUND` for a user that is soft-deleted, deleted or unknown (D-498). It resolved without ending the sessions of a soft-deleted user, which `restore` then brought back. `User.setPassword` says of such a user that it does not exist, no longer that it has no password.
