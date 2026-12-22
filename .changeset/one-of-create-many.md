---
'ultimabase': patch
---

Security: `createMany` refuses `create` and `connectOrCreate` on a `oneOf`, as it does on a `one`. Untyped data could write them without the field's create rule seeing the value.
