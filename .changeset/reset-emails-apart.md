---
'@ultimabase/password': patch
---

Password-reset emails are counted apart from the emails a user asks for (D-502): an account receives at most three resets per hour, and three verifications and email changes together. They shared one count, so a stranger who asked for three resets of an address kept its user from verifying or changing their email for an hour.
