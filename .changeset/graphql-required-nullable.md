---
'@ultimabase/graphql': patch
---

A json value or a function's input left out a property its schema requires
but lets be `null`, which GraphQL types as optional, and was refused with
`VALIDATION_FAILED`: the property left out is now `null` (#468). In a json
value of a generated mutation, a `null` sent to an optional property that
refuses `null` is now read as left out, as functions already read it (#375).
