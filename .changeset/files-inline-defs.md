---
'@ultimabase/files': patch
---

An inline value whose schema has an id, as `.meta({ id: 'ImageSize' })` gives
one, is typed in GraphQL and REST: `size: ImageSize` instead of `size: JSON`
(#378). Two inline values of one field naming one id with different shapes now
stop startup.
