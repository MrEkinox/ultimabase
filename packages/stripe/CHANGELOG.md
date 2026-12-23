# @ultimabase/stripe

## 1.4.0

### Minor Changes

- b0e7b49: A catalog sells in several currencies: an `amount` is a number, in the default `currency` as before,
  or an object with one amount per currency, `{ eur: 9_90, gbp: 8_90 }`. Stripe shows each payer their
  local currency; `stripe.checkout` takes a `currency` to choose it, and `stripeCatalog(currency: "gbp")`
  and `stripe.catalog('gbp')` give the amounts in it. Subscriptions and purchases have a new field,
  `currency`, the one their `amount` is in. In tests, `account.pay(url, { currency: 'gbp' })` pays as a
  payer Stripe shows pounds to.

  The new field needs a migration in every application with `defineSubscription` or `definePurchase`:
  run `ultimabase migrate create`. A row written before holds `null`, the default currency, until its
  payer's next sync. A model that already declares its own `currency` keeps it.

  A currency added to a price by hand in Stripe's Dashboard and absent from the catalog counts as
  removed: the next `applyStripeCatalog` replaces that price, and its subscribers keep the old one.

### Patch Changes

- 684ab38: An invoice first read after the period it paid has ended gives no credits, as
  before, and now logs an error with the invoice, the customer and the payer
  (D-504), so that the application can grant them.
- 684ab38: Fixes to subscriptions, refunds and credits:

  - A payer whose customer was deleted at Stripe, and who opens a checkout, no longer keeps an active
    subscription row: it ends as `canceled`.
  - `stripe.cancelAtPeriodEnd` ends a subscription at its period's end when it was to end later.
  - The refund of a purchase whose product left the catalog marks the purchase as refunded and takes
    its credits back.
  - Two syncs of one refund take its credits back once.
  - Grants and spends of several credits at once no longer deadlock.
  - A customer whose trial ended is no longer read again every hour.
  - Deleting a payer no longer enqueues one job per move of its credit history.

- 70617aa: Two syncs of one payment at once no longer give its credits twice: the credit history has two
  unique indexes on `payment` and `credit`, and the later sync fails and runs again. The application
  needs a migration for the new indexes: run `ultimabase migrate create`. It fails while the history
  already holds a payment's credit given twice: remove the extra row, and its credits from the
  balance, first.

  To find those payments before the migration, with your history's table name:

  ```sql
  select payment, credit, reason, count(*)
  from credit_history
  where reason in ('purchase', 'subscription') and payment is not null
  group by payment, credit, reason
  having count(*) > 1
  ```

- 70617aa: The hourly reconciliation reads the events still waiting 500 at a time, so
  that a backlog after a long outage of the jobs no longer loads whole into
  memory.
- 70617aa: `stripe.grant` and `stripe.spend` refuse an amount that is not a positive integer with a
  `TypeError`, as `defineCredit` already did: a raw `{ credit, amount: -500 }` spent added 500.
- 70617aa: Stripe's balance and history models are the shared ledger of `@ultimabase/credits`, which it now
  depends on: the same fields, tables and calls. A balance or history model whose access opens a
  write is refused as `X: only grant, spend and the payment plugins write it, …`.
- 684ab38: A payer in the trash of soft delete keeps its Stripe customer and its
  subscription. The hourly job took it for a deleted payer, canceled its
  subscription and deleted its customer, which `restore` could not bring back.
  Its subscription is still billed while it is in the trash: call
  `stripe.cancelAtPeriodEnd` before the delete to end it. What changed at Stripe
  meanwhile is synced within the hour of its return.
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [b9faac6]
- Updated dependencies [70617aa]
- Updated dependencies [684ab38]
- Updated dependencies [1254d36]
- Updated dependencies [1254d36]
- Updated dependencies [684ab38]
- Updated dependencies [e32a551]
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
- Updated dependencies [684ab38]
- Updated dependencies [00feecd]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [f224c8e]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [cfcf057]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
  - @ultimabase/testing@1.4.0
  - ultimabase@1.4.0
  - @ultimabase/http@1.4.0
  - @ultimabase/credits@1.4.0
  - @ultimabase/jobs@1.4.0

## 1.3.0

### Patch Changes

- Updated dependencies [6927cb2]
- Updated dependencies [581f209]
- Updated dependencies [581f209]
- Updated dependencies [9331864]
- Updated dependencies [581f209]
- Updated dependencies [472467d]
- Updated dependencies [dcfa03b]
- Updated dependencies [472467d]
- Updated dependencies [aad3eeb]
- Updated dependencies [472467d]
- Updated dependencies [581f209]
- Updated dependencies [527f6a2]
- Updated dependencies [3d11c36]
- Updated dependencies [581f209]
- Updated dependencies [581f209]
- Updated dependencies [581f209]
- Updated dependencies [472467d]
  - ultimabase@1.3.0
  - @ultimabase/testing@1.3.0
  - @ultimabase/http@1.3.0
  - @ultimabase/jobs@1.3.0

## 1.2.0

### Minor Changes

- c53258d: The Stripe SDK is the application's own: `stripe` is a peer dependency (`^23.1.0`), so the application and the plugin share one copy, and the application can take a fix of the SDK before the plugin moves. npm and pnpm install it by themselves; with Yarn, add `stripe` to the application's dependencies.

### Patch Changes

- e725655: The npm page shows an example of the package, checked against the repository's examples, and npm lists its keywords. The `ultimabase` page shows the repository's README.
- Updated dependencies [e725655]
  - @ultimabase/http@1.2.0
  - @ultimabase/jobs@1.2.0
  - @ultimabase/testing@1.2.0
  - ultimabase@1.2.0

## 1.1.0

### Minor Changes

- ac3853f: `stripe.cancelAtPeriodEnd(payer, { subscription? })` ends a payer's live subscriptions, or the one
  named, at the end of the period they paid, with no refund, as a ban does (D-415). The rows say when
  they end at once; a subscription already ending keeps its date, and a payer with none changes
  nothing.
- 4d785e2: `stripe.portal({ payer, open: 'change' })` without `product` and `price` opens Stripe's plan picker on the payer's subscription (D-403).
- b789055: A write about a payer locks its `StripeCustomer` row with a locked read (D-418) rather than writing
  `lockedAt`, and the field goes (D-419). On PostgreSQL, create a migration, which drops the column:
  `npx ultimabase migrate create stripe_read_lock`. With a rolling deploy, the older instances' writes
  about a payer fail once it runs, until they stop: to avoid it, delete the `drop column` from the file,
  the column stays, read by nothing, and a migration of your own SQL drops it later.

### Patch Changes

- cdf3467: A billing model whose `access` opens a create or an update, with a `create`,
  `update` or `write` rule or one function for every operation such as
  `allow.public`, now stops the start: the plugin refused those writes anyway,
  so the rule never worked. Give it `{ read: … }`, and `delete` if you had
  one. A grant takes two queries and a spend three, where they took four and
  eight.
- 853c4b0: With `oneSubscription`, a payer's second subscription is the one ended, even
  when both began the same second, as on a frozen test clock: the first one
  stays (#385). A duplicate run that finds the subscription already ended and
  refunded now logs an info line instead of a second error, and Stripe's replay
  of an earlier refund no longer counts as a new one (#386).
- 3d771bd: `stripePlugin`, `applyStripeCatalog` and `stripeSandbox` take a Stripe restricted key, `rk_live_…`
  or `rk_test_…`, as well as a secret key (D-406). Any other value, as a publishable key, is refused
  at start, and the documentation lists the permissions a restricted key needs.
- 747e5d3: The sandbox's helpers are typed as functions that need no `this`, so a suite
  can destructure them (`export const { deliver, cleanup } = sandbox`) without
  the type-aware `unbound-method` lint rule flagging each one. `customerOf` also
  finds the customers `payer` made, which Stripe leaves out of its customer list
  because they sit on a test clock.
- 251d2bd: A Checkout of a catalog with one subscription per payer, and `stripe.cancelAtPeriodEnd`, read only
  the payer's subscriptions at Stripe, not its payments of the last 400 days: a payer with many
  payments costs Stripe as many fewer calls.
- Updated dependencies [4357de4]
- Updated dependencies [cdf3467]
- Updated dependencies [a3cccfd]
- Updated dependencies [251d2bd]
- Updated dependencies [251d2bd]
- Updated dependencies [3a9949f]
- Updated dependencies [3351dff]
- Updated dependencies [cbd484c]
- Updated dependencies [853c4b0]
- Updated dependencies [2c45ea3]
- Updated dependencies [44fd95d]
- Updated dependencies [cdf3467]
- Updated dependencies [6d4666a]
- Updated dependencies [7e2d7d3]
- Updated dependencies [251d2bd]
- Updated dependencies [782d6e6]
  - @ultimabase/http@1.1.0
  - ultimabase@1.1.0
  - @ultimabase/testing@1.1.0
  - @ultimabase/jobs@1.1.0

## 1.0.0

### Minor Changes

- 057365e: Checkout and the portal speak the payer's `locale` (D-382). `stripe.checkout`'s `terms` takes
  `{ acceptance }`, the application's text beside the checkbox; an account with Managed Payments
  refuses it (D-383). The payer's model lists `stripePayer()` in its `use`, and an update that changes
  its profile reaches Stripe by a job; the application does not start without it (D-385). `portal.cancelReasons` asks a
  payer why they cancel (D-384). A sync logs at error level a subscription to a price outside the
  catalog, and a payment for a product the catalog no longer holds; the row of such a subscription
  still ends when Stripe ends it (D-386). `defineSubscription` and `definePurchase` take the
  application's enums for `product` and `price`, so each row is typed; an enum that misses a value of
  the catalog stops the application at start (D-387).
- 10e523a: `stripePlugin({ catalog: true })` adds the public query `stripeCatalog`, in GraphQL and at
  `GET /api/functions/stripeCatalog`: the subscriptions with their prices, and the one-time
  purchases, in their declared order, with their amounts, intervals, trials and credits. It is
  served from the code, without calling Stripe, and typed by the billing models' enums.
  `stripe.catalog()` returns the same value on the server.
- b629458: New package `@ultimabase/stripe`: `defineProduct` and `defineCredit` declare a catalog in code, and `applyStripeCatalog` brings a Stripe account and its customer portal to it from a deploy script, printing the plan first. `stripePlugin` sells the catalog: `stripe.checkout` opens Stripe's Checkout, `stripe.portal` its customer portal, where a card the payer replaces pays the next renewals, and `stripe.syncCheckout` writes a payment as the payer comes back. Its webhook stores Stripe's thin events, and its jobs write them to the models `defineSubscription`, `definePurchase`, `defineBalance` and `defineCreditHistory` declare, without holding a lock while they read Stripe; an hourly job reads Stripe's events to catch one the webhook missed, and a daily job logs a balance that is not the sum of its history or a payment left with no purchase, and with `oneSubscription` a second subscription is canceled and refunded; a purchase, and each paid period of a subscription, gives its credits, `stripe.grant` gives them without a payment and `stripe.spend` spends them, each move written to the credit history. `fakeStripe` from `@ultimabase/stripe/testing` is a Stripe account in memory for tests, whose Checkouts a test pays and whose signed events it delivers to the webhook.
- e289391: `stripe.portal` names the page it opens with `open`, one at a time (D-394), and opens a new one:
  `open: 'paymentMethod'`, the form that changes the payer's payment method, which returns to
  `returnUrl` once done (D-389).

  Breaking: `change` and `cancel` give way to `open`.

  ```ts
  // Before
  stripe.portal({ payer, change: { product: pro, price: 'yearly' } })
  stripe.portal({ payer, cancel: { subscription } })
  // After
  stripe.portal({ payer, open: 'change', product: pro, price: 'yearly' })
  stripe.portal({ payer, open: 'cancel', subscription })
  ```

- e289391: A recurring price takes `trialDays`, from 1 to 730: `stripe.checkout` gives it when the payer has
  never subscribed, and none after (D-391). The call's `trialDays` still wins, and `trialDays: 0` now
  gives no trial.
- 22e0616: `stripePlugin`'s `risk` acts on a payment at risk, off unless set (D-388): `earlyFraudWarning:
'refundAndCancel'` refunds the payment Radar warns of, once, and `dispute: 'cancel'` leaves a
  disputed payment to its dispute; both end the payer's live subscriptions at once, without
  proration, and log a warning. The fake's `warnFraud` and `openDispute` put a test's payment at risk.
- a7127c3: `@ultimabase/stripe/sandbox` runs an application's tests against a Stripe sandbox (D-401): `stripeSandbox({ secret, webhook })` gives payers customers on test clocks, moves those clocks with `advance`, posts the run's customers' events to the webhook with `deliver`, checks the catalog with `expectCatalog`, and deletes what the run made with `cleanup`.
- e289391: `stripe.checkout`'s `terms.acceptance` takes texts by locale, such as
  `{ default: '…', fr: '…', 'pt-BR': '…' }`: the Checkout page's language picks one, then its language
  part, then `default` (D-390). A key that is not a canonical locale is refused.

### Patch Changes

- 4b2278d: `stripePlugin`, its `keys` and `applyStripeCatalog` refuse an option misspelt `key` without quoting
  its value, which may be a secret key: `stripePlugin takes no key.`
- 01f2c61: A subscription's row no longer keeps `scheduledProduct`, `scheduledPrice` and `scheduledAt` once the
  scheduled phase has begun at Stripe: the next phase is read after the one Stripe says is current,
  in Stripe's time, which a test clock moves, rather than by the server's clock.
- Updated dependencies [20aec1b]
- Updated dependencies [b2aa312]
- Updated dependencies [94145f9]
- Updated dependencies [8f82820]
- Updated dependencies [1b9515a]
- Updated dependencies [4b2278d]
- Updated dependencies [458361b]
- Updated dependencies [4c9e506]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [20aec1b]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [51f8f04]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [3099475]
- Updated dependencies [fd85be5]
- Updated dependencies [81f66fb]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [1520a09]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
  - ultimabase@1.0.0
  - @ultimabase/http@1.0.0
  - @ultimabase/jobs@1.0.0
  - @ultimabase/testing@1.0.0
