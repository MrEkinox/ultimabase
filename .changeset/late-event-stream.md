---
'@ultimabase/http': patch
---

An event stream whose handler was still working when the maintenance began
stayed open through it, and sent the rows of the migration. It ends with the
others now.
