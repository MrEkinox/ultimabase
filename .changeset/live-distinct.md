---
'ultimabase': patch
---

A live function follows every field its reads depend on: a relation in a `distinct`, in a `_count`'s `distinct` or in the `distinct` of a count it sorts by, and the field an aggregate's `orderWithin` names. A change to one of them alone left the result as it was.
