---
'ultimabase': minor
---

A model's `beforeCreate` and `beforeUpdate` hooks type each field's value as validation gave it, as
they receive it (D-412): a file reads its `FileOf<O>`, so a hook derives a field from its inline
values in the same write; an ACL reads an `ACL`, a `json` field its schema's output.

Type fix (D-414): the values are unchanged at run time, but a hook written against the old types
may no longer compile. A `json` field without a schema reads `unknown`, as its record does, and is
narrowed before use; a file field reads its file, not its id.
