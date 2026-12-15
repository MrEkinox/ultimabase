---
'ultimabase': minor
---

`allow.caller(rule)` marks a read rule that reads only the caller (D-447). Alone or inside an `anyOf`, it runs once per query with the caller: when it holds, the caller reads every row's value of the field and filters, sorts, aggregates and groups on it, where D-44 kept that to Master. `read: anyOf(author, allow.caller(isEditor))` lets the editors search the notes of every article, and the authors still read only their own. An `allOf`, or a rule of one's own that calls the marked rule, still counts as a read rule.
