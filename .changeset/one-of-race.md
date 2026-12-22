---
'ultimabase': patch
---

A `connectOrCreate` that loses a race to create its row runs once more when it is on a `oneOf`, or when the write also holds an `undefined` value, instead of failing with a unique constraint error.
