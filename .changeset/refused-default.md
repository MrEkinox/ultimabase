---
'ultimabase': patch
---

Three mistakes in a model stop startup with the field's name. A `default` its
own field refuses, such as `f.number({ integer: true, default: 1.5 })`, was
accepted, and every create that relied on it failed. Two `oneOf` kinds that
store their key under one name, such as kind `bC` of `a` and kind `c` of `aB`,
lost one of the two. A virtual's `input` no JSON Schema describes, such as
`z.date()`, stopped startup without saying which virtual.
