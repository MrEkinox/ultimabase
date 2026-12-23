---
'ultimabase': patch
---

A field read rule judges the same record whatever the query selects. A caller who included a relation whose row it cannot read made the rule see `null` in place of its `{ id }`, and a virtual selected without the field it needs was computed even when that field's rule hid it: both could show a hidden field. The rule now always gets the stored keys, and every field it reads.
