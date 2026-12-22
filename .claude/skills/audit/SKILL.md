---
name: audit
description: >
  Audit UltimaBase for security holes, code that can go, performance, tests
  that protect nothing and decisions that turned out wrong: one package, every
  package, or only what changed since a release. An agent writes a read-only
  report, the main session verifies each finding and runs the benchmarks,
  fixes what is internal, and the user picks the fixes that change the public
  API and the decisions to revisit. Use for "audit <package>", "audit all",
  "audit since <version>", "/audit ...".
---

# Audit

## Scope

The user names one of three scopes:

- **One package**, `/audit <package>`: its whole production code and tests.
- **Every package**, `/audit all`: each folder of `packages/`, one after the
  other, in this order: `ultimabase` (the kernel), `postgres`, `realtime`
  and `live`, `auth`, the transports (`http`, `graphql`, `rest`), then the
  other packages from the largest to the smallest by line budget
  (`line-budgets.json`). A package that is in `packages/` but missing from
  this order still gets audited.
- **Since a release**, `/audit since <tag>` (by default the last `v*` tag):
  only what changed. A package created since the tag is audited whole. For
  every other package, the unit is the commits since the tag that touch it
  (`git log --oneline <tag>..origin/main -- packages/<package>`): their
  changed files, the callers and callees of what changed, and the tests
  they added or changed. Code the commits did not touch is read only to
  judge the change. This scope adds the [release check](#release-check).

## Six questions

In this order:

1. **Security.** Can a caller read, write or run what its rules refuse? Can a
   request crash, hang or exhaust the server? Does a secret or another user's
   data leak?
2. **Code that can go, or catch up.** Dead code, the same rule written
   twice, code the kernel or a dependency already does, options and branches
   nothing uses. And code that has not caught up with the API: a capability
   the kernel, another package or a dependency gained after the code was
   written (an operator, an option, a hook, a helper, a faster path) and
   that a plugin, an example or the kernel itself still does by hand, or
   does not use where it would make the code shorter, faster or safer.
3. **Performance.** Did a change since the reference release make something
   slower? And what can be made faster, even when nothing got slower? Each
   audit looks for gains: walk each hot path (a read, a write, a request, a
   live event, a job), list what it does per call and per row, and try to do
   less of it. A gain is kept when a measure shows it beyond the noise, the
   same tests pass and no check is lost.
4. **Tests that protect nothing.** A test no credible bug turns red: no
   assertion, a value compared with itself, an expected value the code under
   test produced, a mock that does what the test asserts, a copy of the
   source (an export list, a grep of a string), the same contract tested
   twice at the same boundary, a refusal that passes for another reason, a
   name that promises more than its assertions, production code that only
   tests call. A test that guards a public API, security, stored data, a
   migration, a default or a package's contents stays, even when it looks
   like the code. And the reverse: a line no test guards (its mutation
   survives).
5. **Decisions to revisit.** A recorded decision whose stated goal the code
   or a measure shows it misses; one that the examples, the documentation or
   a later decision has to work around; one whose "Why" no longer holds
   (the kernel or a dependency changed, a rejected option became cheap). The
   question is whether the decision was wrong, not only whether the code
   follows it.

6. **Code that works but could be better.** Knowing what the code must do,
   would one write it this way today? A simpler algorithm, a state that need
   not exist, two passes that are one, a special case the general one already
   covers, a query the database does better, a type that would make a check
   useless. The proof is the rewrite itself: the same tests pass, and it is
   faster by a measure, or removes branches, states or lines that can be
   counted. "Cleaner" with no number is an opinion.

A finding is a concrete case that fails, leaks, costs, duplicates, protects
nothing, shows a decision missing its goal, or has a better rewrite that a
number proves. Opinions on style, naming or structure are not findings.

## Rules

- One unit at a time: a package, a slice of one, or the changes of one
  package since the tag. When its report holds no public choice, the next
  starts at once; when it holds one, the user decides before the next
  starts, while the context is fresh, and the chosen fix is made then. The
  user may ask for all the public choices at the end instead.
- A unit of more than about 8,000 lines to read is split in slices of
  related files, one agent per slice. In the scope since a release, the
  small changes of several small packages may share one agent.
- Agents run one after the other, or up to four at once when the user agrees
  to the cost. In parallel, each has a checkout of its own
  (`git worktree add --detach`), since a mutation in a shared one would
  break the tests of the others, and the kernel's units come first.
- A recorded decision (`docs/decisions.md`) is never a code finding: code
  that follows it is right. Whether the decision itself is right is question 5. When changing it changes the public API, or trades security against
  performance, the answer goes to the user, with the decision's text, the
  evidence and what changing it would cost, and it is never changed without
  them. When the change stays internal, the main session decides, records
  the amendment before the code, and reports it.
  A finding against the code cites the decision it applies, as well.
- What the tools already check is never a finding: formatting, types, lint,
  `any`, file length, line budgets, coverage, a `Breaking:` changeset
  without a major version, a major version without its upgrading section.
- Every finding gives a concrete case: the input, the caller or the sequence
  of calls, and what goes wrong. Dead code is proved by a grep of the whole
  repository, `examples/` and `website/` included.
- Agents never run benchmarks, never edit the repository and never write
  files: the report comes back as text. The main session runs the benchmarks.
- A verified finding whose fix stays internal, and makes neither security
  nor performance worse, is fixed without asking (`AGENTS.md`, Working,
  point 4); removing a test that protects nothing is internal. One that
  changes the public API, what a developer writes or sees, waits for the
  user's choice. A trade-off between security and performance goes to the
  user, with its numbers.
- All the fixes of one audit go on one audit branch, one commit per fix, so
  that each unit reads the code the previous ones fixed. It becomes one pull
  request at the end, security fixes included: while one application runs
  UltimaBase, a hole waits for it like any other fix. Nothing is pushed and
  no pull request is opened without the user's confirmation.

## 1. Prepare

- State the "done" criterion: a verified report for each unit of the scope,
  the benchmarks compared with the reference, and the user's choices.
- Advise the model and effort: the agent on Opus at high effort; the main
  session as it is.
- Audit in a checkout of the audit branch, in the scratchpad, never in the
  user's checkout; the agent runs its tests there and edits nothing:

  ```sh
  git fetch origin
  git worktree add -b audit/<scope> "$SCRATCHPAD/audit" origin/main
  cd "$SCRATCHPAD/audit" && yarn install --immutable
  ```

- The reference is the last release tag (`git tag --sort=-creatordate`,
  `v*`), or the tag the user named. List the units: for one package or
  every package, the packages; since a release, the packages
  `git diff --stat <tag>..origin/main -- packages/` touches, each with its
  commits, and the ones created since the tag.

## 2. The agent's report

Start each agent with this brief, filled in:

> Audit `<unit>` of UltimaBase, read-only, in `<checkout>`. You may run its
> tests (`yarn vitest run packages/<package> --coverage.enabled=false`), try
> a mutation of a line and restore it at once (`git diff` empty after), and
> write probe tests under `<scratchpad>/probes/`, outside the repository;
> you may not leave an edit in the repository, write other files or run
> benchmarks.
>
> Map first: read `AGENTS.md`, the package's `src/index.ts`, its entry points
> (plugin hooks, routes, commands, functions), its tests, and the decisions it
> cites (`grep -n '^## D-' docs/decisions.md`, then read those entries and the
> ones named in their `Amended by` line). Say which load you assume: many
> users and several server processes on one PostgreSQL database. `<changes>`
>
> Look for, in this order:
>
> 1. Security: a rule a transport, a hook, a nested write, a relation, a
>    filter or a live read bypasses; Master reached by a caller who is not;
>    unvalidated `unknown` input; SQL built from input; a token, hash or
>    private field returned or logged; an error that tells what a caller may
>    not know; a request whose size, depth or count has no limit; a write
>    that fails half-done, or ends before the check that should stop it.
> 2. Code that can go: an export, option, branch or file nothing uses (grep
>    the repository, `examples/` and `website/`); the same rule in two places
>    or two packages; code the kernel, the platform or an installed
>    dependency already does; a capability the API gained since the code
>    was written that the code does by hand or does not use yet. Count the
>    lines that would go, or what the capability would gain.
> 3. Performance: work done per request or per row that could be done once;
>    a query per item; a list or map that only grows; a hot path that
>    allocates, copies or serializes more than it needs; and anything the
>    commits since `<tag>` added to a hot path. Then look for gains where
>    nothing is wrong: for each hot path, the work per call and per row, what
>    could be cached, precomputed, batched, joined or skipped, and the change
>    that would do it.
> 4. Tests that protect nothing: for each test, the bug that would turn it
>    red; a test with none (no assertion, an expected value the code made, a
>    mock that does the asserted work, a copy of the source, a duplicate of
>    a stronger test, a refusal that passes for another reason, a name its
>    assertions do not keep), proved by a mutation a stronger test catches
>    too; and the lines of the unit whose mutation no test catches.
> 5. Decisions to revisit: for each decision the unit applies, does the code
>    or a measure show it reaches its stated goal? Do the examples, the
>    documentation or a later decision work around it? Does its "Why" still
>    hold? Quote the decision's line and the evidence.
> 6. Code that works but could be better: a simpler algorithm, a state or a
>    branch that need not exist, passes that merge, a special case the
>    general one covers. Write the rewrite, run the tests on it, restore the
>    file, and give the numbers: lines, branches, queries or allocations. No
>    number, no finding.
>
> Code that follows a recorded decision is not a finding against the code;
> the decision itself may be one, under 5. What the tools check (types,
> lint, budgets, coverage) is never a finding. Each finding needs a concrete
> case, and a probe test or a mutation when you can make one.
>
> Report in English, as text, at most 20 findings, numbered, grouped as
> **Must fix**, **Should fix**, **Nice to have**, **Decisions to revisit**.
> For each: a title, its `file:line` (or `D-n`), then **What this is**,
> **Problem** (the concrete case), **Fix**, **If we skip it**, and for
> performance the cost you expect. End with: **Verdict**, **Lean** (lines
> that could go, production and tests apart), **Performance leads** (what a
> benchmark should measure), **Not checked**.

`<changes>` is, for one package or every package: "Since `<tag>`, these
commits touched it: `<log>`." Since a release: "Audit only these commits
and what they changed, with the callers and callees of each change:
`<log>`. The package is new since `<tag>`: audit all of it." (the last
sentence only for a new package).

Save the agent's report in the scratchpad as `audit-<unit>.md`.

## 3. Verify every finding

The main session checks each finding before the user sees it:

- A bug or a hole: a probe test that fails on `origin/main`. Compare ids or
  values, not counts, so that a probe cannot pass by accident.
- A missing test: mutate the code the test would guard; the suite still
  passing proves the gap.
- A test that protects nothing: every mutation it catches is caught by a
  test that stays, or it catches none; name those mutations and the tests
  that stay. Restore each mutated file, and show `git diff` empty.
- Code that can go: the grep, then remove it in a scratch copy and run the
  package's tests and `yarn validate`.
- A performance lead: a measure, as in step 4. Unmeasured, it stays
  "plausible". Try each lead rather than only list it: write the faster
  version, measure both, keep it if it wins, and report the ones that did
  not, with their numbers, so that the next audit does not retry them.
- Code that could be better: apply the rewrite, run the package's tests, and
  count or measure what it gains.
- A decision to revisit: the decision's text, and the probe, measure or
  quote that shows its goal missed or its "Why" gone.

Give each finding a verdict: **real** (with its proof), **plausible** (not
proved, say why), or **false positive** (dropped, say why).

## 4. Performance

The main session runs the benchmark that covers the unit, on the reference
tag and on `origin/main` (or the fix branch), back to back on the same calm
machine, three times each, and compares the medians:

| Package                           | Benchmark                       |
| --------------------------------- | ------------------------------- |
| `ultimabase`, `postgres`          | `bench/writes`, `bench/compare` |
| `rest`, `graphql`, `http`, `auth` | `bench/http`                    |
| `realtime`, `live`                | `bench/realtime` (chosen cases) |
| types of `ultimabase`             | `bench/typing`                  |

- The reference runs in a checkout of its own, installed there
  (`yarn install --immutable`): `node_modules/ultimabase` must link to its
  own `packages/ultimabase`, or Node finds another one higher up.
- Each bench's `README.md` says how to run it; PostgreSQL is on
  `localhost:54318` unless `BENCH_DATABASE_URL` says otherwise.
- Every run has a hard limit (`perl -e 'alarm shift; exec @ARGV' <s> ...`)
  and, when it runs in the background, a fallback wake-up.
- A difference inside the spread of the three runs is noise, not a finding. A
  slowdown beyond it is a finding: name the commit that caused it
  (`git bisect` on the bench when the log does not tell).
- A package no benchmark covers: say so in the report, with the case a
  benchmark should measure for it.

## Release check

In the scope since a release, after the packages, read every changeset
pending since the tag (`.changeset/*.md`) against the commits:

- Each change a developer sees (an export, a type, an option, a default, a
  route, a shape, an error, documented behaviour) has a changeset, in the
  package it changes.
- A change that breaks, as D-397 point 2 defines it (an application's code
  that compiled and ran must change, a client's request that succeeded
  fails, a migration changes or removes stored data), says so in a
  `Breaking:` paragraph. The tools check the rest once that word is there;
  a break that does not say so is what they cannot see, and is a **Must
  fix**.
- A security fix that refuses what was accepted before says so in its
  changeset, as D-397 allows in a patch version.
- A migration the change needs is named in its changeset, and a new public
  feature has its page or section in `website/content/docs/`.
- Each capability the release adds (a `feat` or `perf` commit since the
  tag, in any package) may serve code the commits did not touch. Name what
  it makes possible and what code did instead before it, then search every
  package, `examples/`, `bench/` and the documentation, the untouched ones
  included: each place that could use it and does not yet is a finding of
  question 2.

## 5. Sort

Split the real findings in three:

- **Internal:** the fix changes nothing a developer writes or sees, and the
  benchmark shows no slowdown. Fix it now, as in step 7, and choose the best
  fix yourself; a choice no decision covers is recorded as one.
- **Public:** the fix changes an export, a type, an option, a default, a
  route, a shape, an error or documented behaviour, or trades security
  against performance. Keep it for the user, with real before/after code.
- **Decisions to revisit:** an internal one is decided now: keep it, or
  amend it before the code as in step 7, and report it with its evidence.
  A public one, or one that trades security against performance, is kept
  for the user, with the decision's text, the evidence, before/after code,
  and a recommendation: keep it, amend it, or replace it.

A bug fix that brings the code back to what the documentation already says
is internal.

## 6. Report to the user

In French (`CLAUDE.md`), short, the result first:

- the findings, one line each, with their verdict and proof;
- the internal fixes made, with their commits;
- the public choices, each with before/after code and a recommendation;
- the internal decisions revisited, each with its evidence and what was
  decided, with its commit;
- the public decisions to revisit, each with its evidence and a
  recommendation;
- the benchmark table: case, reference, now, change;
- the lines that could go, production and tests apart, and the fixes not
  worth doing, with why;
- since a release, the release check: what is missing from the changesets.

With public choices or public decisions to revisit, wait for the user's
answer and make the chosen fixes; without, start the next unit.

## 7. Fix

On the audit branch, for the internal fixes and the public ones the user
chose:

- each bug fix with a regression test that fails without it;
- a new or amended decision before the code it governs; a decision the user
  chose to change gets its amendment (`Amended by`) or its replacement
  first;
- the documentation of `website/content/docs/` (never a frozen version);
- a changeset, a line budget moved in the commit that says why;
- coverage kept at 90 % of each package after a test is removed;
- `yarn validate` passing, its result quoted;
- the benchmark run again when a fix touches a hot path.

Remove the audit worktree with `git worktree remove` once the pull request
is merged. Tick the roadmap's audit item only when every package is audited.

## Lessons

Add here what each audit teaches: a false positive's cause, a missed finding,
a step that cost more than it found. The skill improves one audit at a time.

- `auth` (2026-11-09, trial in the manner of Ponytail's `/ponytail-audit`): 4
  findings, 0 false positives. A sub-agent cannot write files, and without
  dependencies it cannot run a probe: hence the checkout of step 1 and the
  report as text. A new public export needs a documented example
  (`scripts/docs.test.ts`): weigh that before proposing one.
- `ultimabase`, slices 1 and 2 (2026-11-09): a passing suite does not guard a
  fix. A cache's reset and a value's normalisation in two `memory()` fixes
  survived their mutation until a test was added for each: mutate every line
  a fix adds, and keep the line only if a test then fails.
- `ultimabase`, slice 3 (2026-11-09): `tsc -p .` misses what `yarn typecheck`
  and `yarn lint` catch (isolated declarations, a value of type `any`
  returned): check each fix with those, not with `tsc` alone. A commit message
  or changeset states only what a probe showed: one said that `update` picked
  any row, the probe showed it refused.
- `ultimabase`, benchmark (2026-11-09): the reference checkout had no
  `node_modules`, so its benchmark imported an older `ultimabase` from a
  parent folder and showed gains no commit made. A gain or a loss no commit
  explains is checked before it is reported.
- `postgres` (2026-11-09): a "nice to have" (a delete's notification past
  150 keys) hid a failing delete from 100 keys on, which only its probe
  showed: probe a finding before ranking it. In the benchmark, the side run
  first in each pair was faster by 0.7 % on `createMany`, ranges apart; run
  in the other order, the gap was gone. Rerun a gap in the reverse order
  before calling it a slowdown.
- `realtime` (2026-11-09): the first probe of a race passed, because
  `memory()` resolves in microtasks and nothing interleaved; a `beforeFind`
  that waits on a `setTimeout` showed 5 reads opened at a limit of 2. A
  concurrency probe needs a real wait. Vitest hides a passing test's logs:
  to read a probe's value, make its assertion fail. A depth finding in a
  package behind the transports is weighed against their `maxDepth` first.
- `http` (2026-11-09): 17 findings, 1 false positive (a "duplicate" status
  map that holds other codes). A fix at the line budget's edge paid for
  itself by removing a check its new `try` already covered, and dead exports
  freed room: look for lines to drop before raising a budget. A fix that
  looks internal can contradict a decision's point (D-218's Master over the
  limit, D-116's entry that is not an address): read the decision before
  sorting the finding. Socket-level probes (`node:net`) prove what `fetch`
  cannot send, as an upgrade's raw `Host`.
- `rest` (2026-11-09): two performance commits passed their package's tests
  but broke the line budget, unseen until the next `yarn validate`, and the
  budget had to be amended into each. Run `yarn budgets` before each commit,
  not only `yarn validate` once per batch. A choice a decision makes "as
  GraphQL does" (D-144's document, served always) is checked against what
  GraphQL does now: its introspection had closed in production since.
- `jobs` (2026-11-09): a bound proposed to the user came from JavaScript's
  date range (8.64e15 ms), but the kernel stores only years 1 to 9999
  (D-94): a delay the proposal accepted still failed on the row. Find the
  narrowest layer's limit before proposing a bound, and say so when the fix
  differs from the proposal. A test that computes a bound from `Date.now()`
  failed by one millisecond: freeze the clock around it.
- `password` (2026-11-09): a test of a full hash queue over HTTP never
  filled it, because each round trip let the queue drain: drive a busy-queue
  test through the commands, in one process turn. A `hashed ?? hash()`
  parameter left a mutant no test could kill, since a double hash is
  invisible: prefer a signature where each caller does the work it needs. A
  mutant replaced the first of two identical guards in the file and survived
  for the wrong reason: mutate a string that occurs once.
- The skill (2026-11-29): it only knew whole packages, and its order of
  packages had gone stale (`sentry` and `stripe` were missing). A scope is
  now a rule over `packages/` or over the commits since a tag, not a list.
- `ultimabase` since 1.0.0 (2026-11-29): a probe of a race needs a control
  that tells it apart: a savepoint mutation showed nothing until the upsert
  read its row first, through a `beforeUpdate`, since an upsert's create
  path does not begin the transaction. Prettier splits long lines, so a
  mutation by `perl -pi` missed its line: use `perl -0pi` on the formatted
  text, and check the diff before running. A mutation that survives can
  show a redundant check rather than a missing test: D-429's count check was
  removed, not tested. A decision's "Why" is checked against the adapters'
  real schema: D-426 followed `one` keys for a database cascade that no
  model's foreign key has. The maintainer decides only decisions that change
  the public API; plumbing is decided, recorded and reported.
- `files` since 1.0.0 (2026-11-29): a kernel fix that passed the kernel's
  tests broke a plugin: `structuredClone` made new objects of the files a
  plugin knows by identity, and 22 files tests failed. Run every package's
  unit tests after a kernel change, not only the kernel's.
- Small packages and the benchmarks since 1.0.0 (2026-11-29): a regression
  test that sent 600 sign-ins passed alone and timed out under the load
  of `yarn validate`: run it before closing a unit, not once at the end.
  A kernel micro-benchmark's gap of 1 µs in 25 moved by as much between
  two runs of one commit: bisect only with runs interleaved across commits,
  and compare the reference with `origin/main` as well as the audit branch,
  so that a cost the release made is not charged to the audit.
- Every package (2026-12-22, the first audit by Opus 5.6), the findings: an
  agent's fix is a proposal. Several were partial, two were wrong (a guard
  that would have broken a documented use of `identify`), and one speed-up
  had a bug no test saw. Read its diff, check it against the documentation,
  and measure its speed again: a gain announced at 36 % was 11 %. A hole found
  in one transport is probed in the others at once. A fix that reuses a
  mechanism is tried in the states its first user never met: `apart` hung on
  `memory()` after a query in the same transaction.
- Every package, the tests: a fake that leaves out what the real service
  sends hides a defect (RevenueCat's price of 0 on a cancellation). A contract
  case that does nothing when a capability is absent does not notice a wrapper
  that drops it. A type error met while writing a test may be a defect of the
  public types. A test of "after the write" needs a gate, not a timer, and
  `vi.waitFor` moves a faked clock. Compare the number of tests before and
  after a scripted edit of a test file.
- Every package, the mutations: start green, run `unit` and `unit-mocking`
  both, and check that the test that fails is the one meant to. "No test file
  found" is not a killed mutation. A lock's mutation is run several times with
  slowed writes: one that survived led to a second deadlock. Save the patch
  before and compare it after, since a run cut by its time limit leaves its
  mutation, and end the whole process group: a worker looped for two hours. A
  line whose only effect is speed has no mutation: keep it on a measure.
- Every package, the speed: a query made faster for a large table is measured
  on a small nested page too. D-489 made a page 9 times faster and a nested
  list 11 % slower, which only `bench/http` showed; the SQL sent on both
  sides, recorded by a preload on `pg`, told why. A gap on one short case is
  measured again with more writes before it is called one: two of three were
  noise. The final checks come after the last code change.
