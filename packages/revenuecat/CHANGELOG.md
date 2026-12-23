# @ultimabase/revenuecat

## 1.4.0

### Minor Changes

- 70617aa: `@ultimabase/revenuecat` tracks purchases made in the App Store, Google Play and Web Billing through
  RevenueCat: a catalog in code names each price's store product ids, and RevenueCat's webhook keeps
  the application's subscriptions, purchases, credit balances and their history in step, in the
  currency each payer paid. `revenueCat.portal`, `cancelAtPeriodEnd`, `sync`, `grant`, `spend`,
  `grantEntitlement`, `revokeEntitlement` and `catalog` carry Stripe's names. A refund the App Store
  reverses gives its credits back. With `@ultimabase/stripe`, a payer keeps one balance.
  `@ultimabase/revenuecat/testing` fakes a project, where a test buys, renews, cancels, refunds and
  expires in a line each, and `@ultimabase/revenuecat/sandbox` runs an
  application's tests against a RevenueCat sandbox.

### Patch Changes

- 1254d36: The packages accept the compatible versions of their dependencies (`"hono": "^4.13.28"`, where they asked for `4.13.28` alone): an application takes a security fix of `hono` or `ws` itself, with `yarn up -R hono` or `npm update hono`, without waiting for a release of UltimaBase. `pg` and `kysely` stay at the exact version `@ultimabase/postgres` is tested with.
- 684ab38: `revenueCat.portal` gives the page of a subscription in billing retry when the payer has no live one (D-500), where the payer changes the card. It threw `NOT_SUBSCRIBED`.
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
