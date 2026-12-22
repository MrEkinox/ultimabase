# UltimaBase agent guide

The contract for every coding agent and contributor.

## Decisions

[docs/decisions.md](docs/decisions.md) is agreed and binding; record a new
decision there before building on a choice it does not cover. It is long:
list its entries with `grep -n '^## D-' docs/decisions.md`, read the ones a
change cites, and the entries named in their `Amended by` line.
[docs/roadmap.md](docs/roadmap.md) tracks the current phase.

## Working

1. Inspect Git status and preserve unrelated changes. Never push, publish or
   change GitHub state without explicit confirmation.
2. Work on a focused branch; isolate parallel work in its own `git worktree`.
3. Implement only what a recorded decision, a failing test or the maintainer
   asks for. No speculative APIs, options, packages or infrastructure.
4. Stop and ask before a choice that is not covered by a recorded decision
   and that changes the public API: what a developer writes or sees, such as
   the packages' exports, their types, options and defaults, the transports'
   routes, shapes and errors, and the behaviour the documentation describes.
   An internal choice is the agent's to make and record as a decision, as
   long as it makes neither security nor performance worse; a trade-off
   between the two goes to the maintainer, with its numbers.

Tick a roadmap item in the commit that completes it.

## Code quality

- No `any` in any form. Validate `unknown` at untrusted boundaries.
- Production code files stay under 400 lines (Oxlint `max-lines`); tests and
  documentation are exempt.
- Each package has a line budget for its production code in
  `line-budgets.json`, checked by `yarn budgets` (D-69). A new package gets its
  budget in the commit that creates it; a budget changes only in a commit that
  says why.
- Each package a server runs has a benchmark under `bench/`, checked by
  `yarn benches` (D-422). A new package arrives with its case.
- Every bug fix gets a regression test.
- Each package covers at least 90 % of its production code on lines,
  statements, functions and branches, checked by `yarn test` (D-85). No
  coverage-ignore comments.

## Validation

`yarn validate` (format, types, lint, budgets, tests) must pass before a merge
into `main` and must stay under 120 seconds (D-06, D-493). Tests that need
PostgreSQL are named `*.postgres.test.ts` and run with `yarn test:postgres`,
outside `yarn validate`. Report any check that failed or was not run.

Rules live in tools (types, lint, CI checks) rather than in documents: to
understand a change, read this file and the package it touches, nothing else.
