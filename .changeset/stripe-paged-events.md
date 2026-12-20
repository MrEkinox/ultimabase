---
'@ultimabase/stripe': patch
---

The hourly reconciliation reads the events still waiting 500 at a time, so
that a backlog after a long outage of the jobs no longer loads whole into
memory.
