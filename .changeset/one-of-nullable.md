---
'@ultimabase/graphql': patch
'@ultimabase/rest': patch
---

A required `oneOf` is nullable in the GraphQL schema and the OpenAPI document, as a `one` is. A
target the caller may not read makes it `null`, which the non-null type refused: one hidden target
nulled the whole list with an `INTERNAL` error.

```graphql
# Before
type Pin {
	target: PinTarget!
}
# After
type Pin {
	target: PinTarget
}
```

A generated client reads `target` as `PinTarget | null` and checks it before reading `kind`.
