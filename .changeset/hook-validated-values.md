---
'ultimabase': minor
---

A model's `beforeCreate` and `beforeUpdate` hooks type each field's value as validation gave it, as
they receive it (D-412): a file reads its `FileOf<O>`, so a hook derives a field from its inline
values in the same write; an ACL reads an `ACL`, a `json` field its schema's output.
