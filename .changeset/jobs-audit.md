---
'@ultimabase/jobs': patch
---

Fixes to the runs of jobs:

- During a deploy, a recurring job whose `every` or `cron` changed keeps its new schedule. A server
  of the old version that ran it wrote its own next time, as far as its old schedule put it.
- A failed run waits from its failure, as documented. The wait counted from its start, so a job that
  times out after 30 seconds ran three times in a row.
- A due run of a keyed job that a transaction is joining is started once. Every pass started it
  again and held one more connection, until the transaction ended.
- `runJobs()` runs any number of due runs. Above 2,000, it stopped as for a job that enqueues itself.
