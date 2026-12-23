---
'@ultimabase/realtime': patch
---

When a user's row changes and a live query's rows stay the same, the server
sends only the rows the user now reads otherwise, instead of every open list
whole. A field such as "last seen" no longer sends anything.
