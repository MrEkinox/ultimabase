---
'@ultimabase/graphql': patch
---

The bound on a document's field pairs counts two identical leaves, as the
`id` and `__typename` of fragments spread side by side, for a twentieth of a
pair, so a page built from colocated fragments is no longer refused (#359).
The refusal names the key: `The document repeats "owner" 38 times under one
name (1,018 field pairs, at most 1,000). Ask for it once, or merge the
fragments that repeat it.`
