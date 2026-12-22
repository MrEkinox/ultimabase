---
'@ultimabase/live': minor
---

An Apollo link above `ultimabaseLive()`, such as an `ErrorLink`, now sees a
growth that the server refuses, as it sees the other failures of a live read
(#481). The list keeps its rows, and `useLiveSubscription` still hands the
`LiveError` to `error` and `onError`, once.

If your `ErrorLink` shows subscription errors and an `onError` shows a refused
`fetchMore` as well, remove the `onError`: the message would show twice.
