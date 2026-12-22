---
'@ultimabase/realtime': patch
---

A live read no longer keeps showing what its caller lost the right to read, in four cases: a many-to-many link removed below the first relation of a read rule or a filter, as a member who leaves a team; a right removed while the connection opens; a right removed while a list is planned; and a right removed, or a write made, while a live function runs for the first time.
