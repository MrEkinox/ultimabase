---
'@ultimabase/live': minor
---

`useLiveSubscription` takes Apollo's `skipToken` in place of its options, as `useSubscription` does: `useLiveSubscription(Messages, id ? { variables: { chat: id } } : skipToken)` subscribes once `id` is known. A `skipToken` used to start the subscription without its variables. `@ultimabase/live` now needs `@apollo/client` 4.3 or later, the first whose `useSubscription` takes `skipToken`.
