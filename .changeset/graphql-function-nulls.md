---
'@ultimabase/graphql': patch
---

A function's optional input reads a `null` sent over GraphQL as left out,
nested inputs too, instead of refusing it with `VALIDATION_FAILED`: GraphQL
prints such an input as nullable, so clients send `null` (#375). An input
that takes `null` still receives it, and generated mutations keep `null` as
"clear".
