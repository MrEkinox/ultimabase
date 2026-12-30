# @ultimabase/password

## 1.4.0

### Patch Changes

- 1254d36: The packages accept the compatible versions of their dependencies (`"hono": "^4.13.28"`, where they asked for `4.13.28` alone): an application takes a security fix of `hono` or `ws` itself, with `yarn up -R hono` or `npm update hono`, without waiting for a release of UltimaBase. `pg` and `kysely` stay at the exact version `@ultimabase/postgres` is tested with.
- 684ab38: - `User.checkPassword` inside a `transaction` that rolls back still counts its failure. The count was rolled back too, and any number of guesses passed.
  - `changePassword` and `requestEmailChange` are refused when another password was set while the current one was checked. A thief who knew the old password could overwrite a reset made meanwhile, or keep a link that takes the account's email.
  - A reset link still works after the write of the new password failed, for example on a lost connection.
  - A verification link verifies the email it was sent to, not one the account took while the link was opened.
  - A sign-in and an email no longer run the user's default virtuals.
- 684ab38: Password-reset emails are counted apart from the emails a user asks for (D-502): an account receives at most three resets per hour, and three verifications and email changes together. They shared one count, so a stranger who asked for three resets of an address kept its user from verifying or changing their email for an hour.
- 684ab38: `User.revokeSessions` throws `NOT_FOUND` for a user that is soft-deleted, deleted or unknown (D-498). It resolved without ending the sessions of a soft-deleted user, which `restore` then brought back. `User.setPassword` says of such a user that it does not exist, no longer that it has no password.
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [b9faac6]
- Updated dependencies [684ab38]
- Updated dependencies [1254d36]
- Updated dependencies [1254d36]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [00feecd]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [63ce8b2]
- Updated dependencies [f224c8e]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [cfcf057]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
  - ultimabase@1.4.0
  - @ultimabase/auth@1.4.0

## 1.3.0

### Minor Changes

- 581f209: `password({ readEmail })` lets the callers a `CallerRule` allows read every user's `email` and `passwordSetAt`, and filter and sort on them, as a back office that finds a user by email (D-447): `password({ readEmail: isStaff })`. The user and Master read their own as before. In the registered user model, declare the rule apart with the type `CallerRule`: written inline, it reads the model's own type while TypeScript infers it.

### Patch Changes

- 8458985: A sign-up field typed with a `defineEnum` reuses that enum's one GraphQL type in `SignUpInput`, as every other input does (D-150), instead of a `SignUp<Field>` copy that a client could not pass where the model's enum is expected.

  A client that declared a variable of the old type, such as `$channel: SignUpChannel!`, declares the enum's own type instead: `$channel: Channel!`.

- Updated dependencies [6927cb2]
- Updated dependencies [581f209]
- Updated dependencies [581f209]
- Updated dependencies [472467d]
- Updated dependencies [9331864]
- Updated dependencies [581f209]
- Updated dependencies [472467d]
- Updated dependencies [aad3eeb]
- Updated dependencies [472467d]
- Updated dependencies [581f209]
- Updated dependencies [527f6a2]
- Updated dependencies [581f209]
- Updated dependencies [581f209]
- Updated dependencies [581f209]
- Updated dependencies [472467d]
  - ultimabase@1.3.0
  - @ultimabase/auth@1.3.0

## 1.2.0

### Patch Changes

- e725655: The npm page shows an example of the package, checked against the repository's examples, and npm lists its keywords. The `ultimabase` page shows the repository's README.
- Updated dependencies [e725655]
  - @ultimabase/auth@1.2.0
  - ultimabase@1.2.0

## 1.1.0

### Patch Changes

- 4357de4: `httpPlugin({ addressHeader })` reads the client's address in the header its platform sets, as
  `do-connecting-ip` on DigitalOcean App Platform, where `X-Forwarded-For` holds the platform's own
  address (D-405). password's limit of 100 failed sign-ins per address no longer counts a local or
  private address, which every client shares behind a proxy the server does not read.

  http reads a link-local IPv4 address (169.254.0.0/16) as nearby, as it did an IPv6 one: its rate limit
  does not count it, and a request through a proxy from it logs the warning.

- e2cff49: `authPlugin({ onSignIn })` runs before any sign-in method opens a session, with the user's row, the
  client and its address, and the method's name (D-410). A throw refuses the sign-in: a `PublicError`
  reaches the client with its code and `details`, as `ACCOUNT_BANNED`, and opens no session. It runs in
  the session's transaction, so a sign-in record written there commits with it. password checks the
  password first, passes `'password'`, and a refused right password does not count toward the sign-in
  limit. A refused sign-up leaves no user and sends no verification email; a refused password change
  keeps the new password and signs the user out everywhere (D-432). Sign-in methods pass their name
  as the third argument of `plugins.auth.signIn`.
- Updated dependencies [17f287a]
- Updated dependencies [e2cff49]
- Updated dependencies [cdf3467]
- Updated dependencies [a3cccfd]
- Updated dependencies [251d2bd]
- Updated dependencies [251d2bd]
- Updated dependencies [3a9949f]
- Updated dependencies [3351dff]
- Updated dependencies [cbd484c]
- Updated dependencies [44fd95d]
- Updated dependencies [cdf3467]
- Updated dependencies [6d4666a]
- Updated dependencies [7e2d7d3]
- Updated dependencies [251d2bd]
- Updated dependencies [782d6e6]
  - @ultimabase/auth@1.1.0
  - ultimabase@1.1.0

## 1.0.0

### Minor Changes

- 1861475: `sendEmail` receives the application's logger as its second argument, `sendEmail(email, { logger })`, so its lines are named `app` like the functions' (D-368).
- 1d0cb0a: Breaking: `sendEmail` receives `user`, the user's row with every field, in place of `userId`; read `email.user.id` for the id. The row is read as Master just before the email goes, so `sendEmail` greets the user or picks their language without its own `findUnique`. A user deleted before its email goes receives none.

### Patch Changes

- 4b2278d: The sign-in failures are indexed by address and time, so the ceiling from one address reads an index instead of the whole table. The application needs a migration for the new index: run `ultimabase migrate create`.
- 4b2278d: Stopping the application waits 10 seconds at most for the emails under way, then warns of those left.
- 4b2278d: A sign-in from an address reads its three limit counts at once: two round trips fewer.
- 4b2278d: A password holding a lone surrogate is refused, as two such passwords hashed alike. An email holding an invisible or control character, such as a zero-width space or a direction override, is refused.
- 1520a09: The kernel publishes each model operation, hook, virtual field and function on Node's tracing channels `ultimabase:operation`, `ultimabase:hook`, `ultimabase:virtual` and `ultimabase:function`, nested, and each error the server logs at error level on `ultimabase:error` with its correlation id. A tool such as an error tracker subscribes to them; without a subscriber, nothing is built.
- Updated dependencies [20aec1b]
- Updated dependencies [4b2278d]
- Updated dependencies [b2aa312]
- Updated dependencies [94145f9]
- Updated dependencies [8f82820]
- Updated dependencies [1b9515a]
- Updated dependencies [4b2278d]
- Updated dependencies [51f8f04]
- Updated dependencies [3099475]
- Updated dependencies [fd85be5]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [1520a09]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
  - ultimabase@1.0.0
  - @ultimabase/auth@1.0.0

## 0.7.0

### Patch Changes

- ae007a2: A sign-in or sign-out sent over a GraphQL WebSocket fails without ending or opening a session, and auth's API gives sign-in methods `selfOrMaster`, the check password's user commands now share.
- 1f34e7a: A sign-in with an unknown email no longer answers `TOO_MANY_ATTEMPTS` for good after the server was once too busy to hash, which told the emails that have an account from those that do not.
- 1f34e7a: `requestEmailChange` is refused past 10 requests per address and hour, as `signUp` is: a signed-in account can no longer test without limit which emails have an account.
- 1f34e7a: A password or an email far longer than its limit is refused before it is normalized: a password of 300,000 `ﷺ` no longer blocks the server for a quarter of a second.
- 1f34e7a: A reset that a busy server refuses with `TOO_MANY_ATTEMPTS` keeps its link: the user retries instead of asking for a new email.
- 1f34e7a: Over a GraphQL WebSocket, `signUp`, `signIn` and `changePassword` are refused with `BAD_REQUEST` before anything is written: a sign-up no longer creates its user, nor a password change its password, then fails at the cookie. `client.cookies.settable` says whether a cookie can be set, and auth's API gives `needsCookies(client)` to refuse the same way.
- Updated dependencies [1f34e7a]
- Updated dependencies [ae007a2]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
  - ultimabase@0.7.0
  - @ultimabase/auth@0.7.0

## 0.6.0

### Minor Changes

- 778bbbc: A plugin's own model relates to the application's user model through `AppUser`: `user: f.one(() => AppUser, { onDelete: 'cascade' })`. Startup resolves it to the model `defineUser` declares, and the user model gains no field. Auth's sessions and linked accounts, and password's hash and tokens, now hold their user this way, and the column `user_id` becomes a `uuid` with a foreign key to the user. Deleting a user through UltimaBase deletes them in its transaction. The foreign key does not cascade, since the kernel runs the cascades (D-54): a delete in raw SQL deletes them first, or fails at commit. Before `migrate deploy`, delete the rows whose user no longer exists, or the cast to `uuid` and the foreign key fail; with the user model stored in `"user"`:

  ```sql
  delete from "auth_session" as "row" where not exists (select from "user" where "user"."id"::text = "row"."user_id");
  delete from "auth_account" as "row" where not exists (select from "user" where "user"."id"::text = "row"."user_id");
  delete from "password_hash" as "row" where not exists (select from "user" where "user"."id"::text = "row"."user_id");
  delete from "password_token" as "row" where not exists (select from "user" where "user"."id"::text = "row"."user_id");
  ```

### Patch Changes

- 6a809d5: A burst of sign-ins no longer holds up the rest of the server: no more Argon2 computations run at once than libuv has threads (4 by default), so a compressed realtime message or a file read no longer waits behind a queue of them. During 400 sign-ins, a live list was told of its writes at p50 53 ms instead of 1350 ms, and the sign-ins took about as long (3.5 s instead of 3.4 s).
- Updated dependencies [e97378e]
- Updated dependencies [778bbbc]
- Updated dependencies [2bccedd]
- Updated dependencies [2bccedd]
- Updated dependencies [f808da8]
- Updated dependencies [7c20553]
- Updated dependencies [2f1baf1]
- Updated dependencies [945b1b3]
- Updated dependencies [4ff9d42]
- Updated dependencies [41b5dca]
- Updated dependencies [703ed93]
- Updated dependencies [76509c3]
- Updated dependencies [a6394ba]
- Updated dependencies [41b5dca]
- Updated dependencies [41b5dca]
- Updated dependencies [ce7e68f]
- Updated dependencies [d6ec5d4]
- Updated dependencies [0a6de4d]
- Updated dependencies [1644bb1]
- Updated dependencies [12edcfd]
- Updated dependencies [a479bca]
- Updated dependencies [0102aa8]
- Updated dependencies [7a8d0d8]
- Updated dependencies [e3d051f]
- Updated dependencies [6140b2b]
- Updated dependencies [0699e37]
  - ultimabase@0.6.0
  - @ultimabase/auth@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [20e2cc5]
- Updated dependencies [efc5f10]
- Updated dependencies [fa67fd3]
- Updated dependencies [3646c66]
- Updated dependencies [9e34dc6]
- Updated dependencies [05cc9ce]
  - ultimabase@0.5.0
  - @ultimabase/auth@0.5.0

## 0.4.0

### Minor Changes

- 215832f: `passwordPlugin({ breached: true })` refuses a new password that appears in
  a known data breach, asking Have I Been Pwned with the first 5 characters
  of its SHA-1; it is off by default, accepts the password when the service
  does not answer within 2 seconds, asks nothing under `NODE_ENV=test`, and a
  production start without the option warns. A new password equal to the
  account's email, or to its local part, is refused. A refused reset keeps
  its link (D-209).
- 957bb20: `User.closeAccount` and `AuthApi.onCloseAccount` are removed (D-211): delete
  the user instead, which ends its sessions, unlinks its accounts and deletes
  its password, so the email signs up again. `email: null` on a user with a
  password account is refused with `email: A password account keeps its
email.`
- 3f23551: The email flows are commands on the user model for server code and tests:
  `User.requestPasswordReset({ email })`, `User.resetPassword({ token, password })`,
  `User.verifyEmail({ token })`, `User.sendVerificationEmail({ id })`,
  `User.requestEmailChange({ id, newEmail })` and
  `User.confirmEmailChange({ token })`. Each runs its function's code and
  resolves once the email has left.

### Patch Changes

- 67d5152: `asUser` takes the user's row as a sign-up or a Master read returns it, whose
  read-ruled fields are optional, instead of refusing it (D-203). A user's
  `email` and `passwordSetAt` are optional in the rows a read returns, since
  only the user and Master read them; `ultimabase` exports `UserRowOf` and
  `Hidden` for it.
- e61e1c2: `requestEmailChange` refuses a taken email with the details of a sign-up,
  `{ model: 'User', fields: ['email'] }`.
- 11b7633: `IssueCodeOf<typeof app>` types the codes the plugins give a
  `VALIDATION_FAILED` issue, which a plugin declares in its types' `issues`.
  The password plugin declares `PASSWORD_LENGTH`, `PASSWORD_IS_EMAIL` and
  `PASSWORD_BREACHED` (D-231).
- 6f37f70: A schema's issue keeps its code when it is in capitals, as `NAME_LENGTH`;
  a library's, as Zod's `too_small`, is left out. The password's refusals
  carry `PASSWORD_LENGTH`, `PASSWORD_IS_EMAIL` and `PASSWORD_BREACHED`, and
  within a function they share the input's path, as
  `['input', 'newPassword']` (D-224).
- 6bbea47: A new password deletes the pending email-change link, a reset or verification link sent to an email the account has left fails, and a sign-in that raced `setPassword` inside an application's transaction ends once it commits (D-212).
- 1d7fda8: `ultimabase` exports `QueryOptions`, the `{ as }` every query, model command
  and `fn.run` take; auth, files and password use it instead of their own
  copies.
- Updated dependencies [67d5152]
- Updated dependencies [957bb20]
- Updated dependencies [4c2d462]
- Updated dependencies [7accc26]
- Updated dependencies [783fc4b]
- Updated dependencies [f38d1fb]
- Updated dependencies [8dca2cf]
- Updated dependencies [4e1a966]
- Updated dependencies [e4c1252]
- Updated dependencies [11b7633]
- Updated dependencies [6f37f70]
- Updated dependencies [9b491fb]
- Updated dependencies [9b491fb]
- Updated dependencies [b65eb74]
- Updated dependencies [1354efd]
- Updated dependencies [b994e6e]
- Updated dependencies [fb807e1]
- Updated dependencies [69699b2]
- Updated dependencies [957bb20]
- Updated dependencies [4b37376]
- Updated dependencies [d76e882]
- Updated dependencies [ebdf8a0]
- Updated dependencies [1a5c324]
- Updated dependencies [b5c22b0]
- Updated dependencies [1d7fda8]
- Updated dependencies [a778695]
- Updated dependencies [adafb1a]
- Updated dependencies [2afc370]
- Updated dependencies [e61e1c2]
- Updated dependencies [844627a]
- Updated dependencies [eb6dbbf]
- Updated dependencies [c9a8228]
- Updated dependencies [501c0cb]
- Updated dependencies [644a24f]
- Updated dependencies [efc4303]
- Updated dependencies [6c1cfe5]
  - ultimabase@0.4.0
  - @ultimabase/auth@0.4.0

## 0.3.0

### Minor Changes

- 876b414: `password()` adds `passwordSetAt` to the user model: when the password was last set by `signUp`, `changePassword`, `resetPassword` or `User.setPassword`, read by the user and Master, `null` once the account closes (D-169). With `sendEmail`, each change but the sign-up's sends a `'passwordChanged'` email to the account once it commits. Run a migration after the upgrade.
- b1bc387: `signedInRun(run)` gives a function's `run` the signed-in `user`, typed, and refuses anyone else with `UNAUTHENTICATED`. password's signed-in functions use it: their message is now `This function needs a signed-in user.`

### Patch Changes

- f84ae27: `User.signIn` and `User.checkPassword` take a function's `client` as the function gets it, `undefined` from server code, under `exactOptionalPropertyTypes`.
- 0f13ad3: Requests at once keep one pending token of each kind per user, as a new one replaces the older. A unique index on `PasswordToken` (`userId`, `kind`) enforces it: run a migration after the upgrade.
- Updated dependencies [41cfff6]
- Updated dependencies [7530d07]
- Updated dependencies [6e8ebf6]
- Updated dependencies [760560a]
- Updated dependencies [21b52bc]
- Updated dependencies [134d951]
- Updated dependencies [1195207]
- Updated dependencies [bc4d6de]
- Updated dependencies [9cd2dd4]
- Updated dependencies [f33c16f]
- Updated dependencies [b06627c]
- Updated dependencies [8ce42f6]
- Updated dependencies [b1bc387]
- Updated dependencies [353c2bf]
- Updated dependencies [a7588c3]
- Updated dependencies [aaf123c]
- Updated dependencies [714d3bb]
  - ultimabase@0.3.0
  - @ultimabase/auth@0.3.0

## 0.2.0

### Minor Changes

- f3a1fac: `User.checkPassword({ id, password }, { as, client })` checks the current password before a sensitive action, opens no session, and is counted per user even without a client. A wrong current password, here and in `changePassword`, now answers `Wrong password.`
- fcca799: `User.closeAccount({ id }, { as })` closes an account and keeps its row: it ends the user's sessions, unlinks their accounts, and runs the listeners sign-in methods register with `AuthApi.onCloseAccount`. password's deletes the hash, the tokens and the email requests, and sets `emailVerified` to `false`, so the email signs up again.
- 99cdfec: `password()` adds a unique `email` field to the user model, which the user and Master read and only Master writes; the password account follows it. `requestEmailChange` and `confirmEmailChange` change the email from a link sent to the new address, and `sendEmail` tells the old one with an `'emailChanged'` email. `AuthApi.unlinkAccount` unlinks one method's account.

  Breaking: `Email` is a union, so read `token` after checking `kind`; a user model that declares its own `email` stops startup; users stored before this release read `email: null` until a Master `User.update({ where: { id }, data: { email } })` writes their account's email.

### Patch Changes

- Updated dependencies [fcca799]
- Updated dependencies [99cdfec]
- Updated dependencies [2c3bf4e]
- Updated dependencies [fd1263e]
- Updated dependencies [6d4f980]
  - @ultimabase/auth@0.2.0
  - ultimabase@0.2.0

## 0.1.2

### Patch Changes

- @ultimabase/auth@0.1.2
  - ultimabase@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies
  - ultimabase@0.1.1
  - @ultimabase/auth@0.1.1

## 0.1.0

### Minor Changes

- 0e885c4: The first release: the kernel, its adapters, transports and plugins, the testing helpers and the starter.

### Patch Changes

- Updated dependencies [0e885c4]
  - @ultimabase/auth@0.1.0
  - ultimabase@0.1.0
