---
'@ultimabase/jobs': patch
---

A pass of the poll or of `runJobs()` claims the due runs of unkeyed jobs it reads with one update
(D-427): 20 due runs take 23 statements, not 42. It reads only as many rows as it has free places.
A keyed run still claims its key as it starts.
