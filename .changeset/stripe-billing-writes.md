---
'@ultimabase/stripe': patch
---

A billing model whose `access` opens a create or an update, with a `create`,
`update` or `write` rule or one function for every operation such as
`allow.public`, now stops the start: the plugin refused those writes anyway,
so the rule never worked. Give it `{ read: … }`, and `delete` if you had
one. A grant takes two queries and a spend three, where they took four and
eight.
