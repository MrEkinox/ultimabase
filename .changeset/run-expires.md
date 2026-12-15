---
'ultimabase': minor
'@ultimabase/realtime': minor
---

A function's `run` receives `expires(at)`: its result stops holding at `at`, and a live function runs
again then, though no write happened (#450). A live function's expiry now reruns that function alone,
without building its caller and its connection's other live reads again.
