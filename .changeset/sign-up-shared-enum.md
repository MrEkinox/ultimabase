---
'@ultimabase/password': patch
---

A sign-up field typed with a `defineEnum` reuses that enum's one GraphQL type in `SignUpInput`, as every other input does (D-150), instead of a `SignUp<Field>` copy that a client could not pass where the model's enum is expected.

A client that declared a variable of the old type, such as `$channel: SignUpChannel!`, declares the enum's own type instead: `$channel: Channel!`.
