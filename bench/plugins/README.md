# Plugin benchmark

Measures what each plugin's hot paths cost: their statements, BEGIN and COMMIT
included, and their time on PostgreSQL. Each case runs next to the same
operation on the same models in an application without the plugin, when one
exists. An optimization of acl, fcm, files, jobs, maintenance, revenuecat, sentry,
soft-delete or stripe is compared with the last run below.

## Running

```sh
node bench/plugins/bench.ts [--runs 200] [--url postgres://…]
```

- The PostgreSQL server is `--url`, else `BENCH_DATABASE_URL`, else
  `localhost:54318`. Each application, with or without its plugin, creates a
  schema of its own and drops it once measured.
- Each case runs a tenth of `--runs` untimed, then `--runs` timed. What a run
  needs, such as the row a delete removes or the uploaded file a create
  attaches, is made before its clock starts.
- The suites run one after the other. Sentry runs last, because `Sentry.init`
  holds for the rest of the process. Its events and spans go to a transport
  that drops them.
- Maintenance answers HTTP requests, so its cases are a `fetch` over a loopback
  socket. The HTTP plugin listens on a free port.
- Stripe runs on the `fakeStripe()` account from `@ultimabase/stripe/testing`:
  no key, no network. Its webhook case delivers a subscription update to the
  application's route and runs the job it enqueued.
- RevenueCat runs on the `fakeRevenueCat()` project from
  `@ultimabase/revenuecat/testing`, likewise. Its cases post an event to the
  webhook and run the sync its job starts: one that changes nothing, and a
  renewal that writes the subscription and gives its credits.
- FCM runs on the `fakeFcm()` project from `@ultimabase/fcm/testing`: its
  cases measure the plugin's reads and its messages, not Google's answers.
- The `files, s3() URLs` suite stores in memory, but signs each URL as `s3()`
  does. The signing is local, so it needs no network.
- The script prints a Markdown table to paste below, with the date, the Node
  and PostgreSQL versions, and the number of runs. A case with no counterpart
  without its plugin shows `—`.

## What it counts

- Every statement the adapter sends, BEGIN and COMMIT included, through its
  `log` option, as `yarn test:postgres` counts them (D-98). A range is the
  fewest and the most statements a run sent.
- `runJobs(), 20 due runs, per run` divides its statements and its time by the
  20 runs one call starts.
- With the jobs plugin, its poll may run during a case and add its statements.
- Times are each case's median and 95th percentile, in milliseconds.
- A caller is completed once per caller object. Each case reuses its caller, so
  the roles read for the user count once, before the first run.

## Runs

### 2026-11-29: a pass claims its unkeyed rows with one update (D-427), 200 runs

After D-426, the same PostgreSQL and Node. The other cases send the same
statements.

| Plugin | Case                            | Before: statements | Before: median | After: statements | After: median |
| ------ | ------------------------------- | -----------------: | -------------: | ----------------: | ------------: |
| jobs   | runJobs(), 20 due runs, per run |                2.1 |           0.71 |           1.1–1.2 |          0.48 |

### 2026-11-29: a row is stale only after a write that may change it (D-426), 200 runs

`e8ea1f47b` before, the same PostgreSQL and Node. A hook that writes another
model, as a job's enqueue or a file's attachment, leaves its row as read. The
other cases send the same statements.

| Plugin | Case                                                   | Before: statements | Before: median | After: statements | After: median | Without, after: statements |
| ------ | ------------------------------------------------------ | -----------------: | -------------: | ----------------: | ------------: | -------------------------: |
| jobs   | create, its hook enqueuing a run in an hour            |                5–6 |           3.08 |               4–5 |          2.45 |                          3 |
| jobs   | create, its hook enqueuing a run due now, until it ran |                  8 |           5.71 |                 7 |          5.02 |                          3 |
| files  | create, a file field set to an uploaded file           |                  6 |           4.14 |                 5 |          3.39 |                          1 |

### 2026-11-29: the reference, 200 runs

`a3cccfd67`, PostgreSQL 18.6 next door, Node 24.20. The first run: nothing to
compare with yet. `runJobs()` reads 0.6 statements a run when a run started on
its own before the timed call, so its range is wide.

| Plugin           | Case                                                   | Statements | Median |   p95 | Without: statements | Without: median | Without: p95 |
| ---------------- | ------------------------------------------------------ | ---------: | -----: | ----: | ------------------: | --------------: | -----------: |
| acl              | findMany, 25 rows of 50, as a user                     |        1–2 |   1.13 |  1.67 |                 1–2 |            0.86 |         0.99 |
| acl              | update by id, as a user                                |          1 |   1.25 |  2.05 |                   1 |            1.02 |         1.32 |
| acl              | create, as a user                                      |          1 |   1.08 |  1.39 |                   1 |            0.99 |         1.19 |
| soft-delete      | findMany, 25 rows, as a user                           |          1 |   0.95 |  1.32 |                   1 |            0.87 |         1.64 |
| soft-delete      | delete by id, as a user                                |          5 |   3.15 |  4.74 |                   1 |            0.85 |         1.11 |
| soft-delete      | restore by id, as a user                               |          1 |   1.26 |  2.30 |                   — |               — |            — |
| maintenance      | GET a plain route, maintenance off                     |          0 |   1.99 |  2.93 |                   0 |            1.92 |         2.72 |
| maintenance      | GET a plain route, maintenance on (503)                |        0–1 |   2.16 |  2.79 |                   — |               — |            — |
| jobs             | create, its hook enqueuing a run in an hour            |        5–6 |   3.10 |  3.77 |                   4 |            2.07 |         2.38 |
| jobs             | create, its hook enqueuing a run due now, until it ran |          8 |   5.73 |  7.33 |                   4 |            2.07 |         2.43 |
| jobs             | runJobs(), 20 due runs, per run                        |    2.1–2.1 |   0.70 |  0.79 |                   — |               — |            — |
| files            | files.upload, a 1×1 PNG, as a user                     |          1 |   0.95 |  1.53 |                   — |               — |            — |
| files            | create, a file field set to an uploaded file           |          6 |   4.07 |  4.67 |                   1 |            0.80 |         0.99 |
| files            | findMany, 25 rows each with a file, as a user          |          1 |   1.17 |  1.37 |                   1 |            0.88 |         1.04 |
| files, s3() URLs | findMany, 25 rows each with a file, as a user          |          1 |   2.78 |  3.31 |                   1 |            0.89 |         1.36 |
| stripe           | stripe.grant, 10 gems                                  |          4 |   2.61 |  3.05 |                   4 |            2.55 |         3.17 |
| stripe           | stripe.spend, 1 gem                                    |          5 |   3.36 |  4.20 |                   5 |            3.38 |         4.73 |
| stripe           | webhook, a subscription updated, until its job ran     |      26–51 |  18.90 | 20.73 |                   — |               — |            — |
| sentry           | findMany, 25 rows, in a request span                   |          1 |   0.98 |  1.62 |                   1 |            0.89 |         1.06 |
| sentry           | create, in a request span                              |          1 |   0.91 |  1.11 |                   1 |            0.86 |         1.06 |
