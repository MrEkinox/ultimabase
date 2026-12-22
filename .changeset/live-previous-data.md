---
'@ultimabase/live': minor
---

`useLiveSubscription` returns `previousData`, the last `data` received, as `useQuery` has one: a
list that shows `data ?? previousData` keeps its rows on screen while those of new variables load,
a search for example (D-472). `data` is still `undefined` meanwhile.
