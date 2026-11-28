---
'@ultimabase/realtime': patch
---

A live read that reaches a model without `realtime()` names the field that reads it and says what
to add: `Post.flaggedByMe reads Flag, which is not live: list realtime() in its use.`
