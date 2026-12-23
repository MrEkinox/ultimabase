---
'@ultimabase/password': patch
---

- `User.checkPassword` inside a `transaction` that rolls back still counts its failure. The count was rolled back too, and any number of guesses passed.
- `changePassword` and `requestEmailChange` are refused when another password was set while the current one was checked. A thief who knew the old password could overwrite a reset made meanwhile, or keep a link that takes the account's email.
- A reset link still works after the write of the new password failed, for example on a lost connection.
- A verification link verifies the email it was sent to, not one the account took while the link was opened.
- A sign-in and an email no longer run the user's default virtuals.
