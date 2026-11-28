---
'@ultimabase/auth': minor
'@ultimabase/password': patch
---

`authPlugin({ onSignIn })` runs before any sign-in method opens a session, with the user's row, the
client and its address, and the method's name (D-410). A throw refuses the sign-in: a `PublicError`
reaches the client with its code and `details`, as `ACCOUNT_BANNED`, and opens no session. It runs in
the session's transaction, so a sign-in record written there commits with it. password checks the
password first, passes `'password'`, and a refused right password does not count toward the sign-in
limit. Sign-in methods pass their name as the third argument of `plugins.auth.signIn`.
