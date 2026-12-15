---
'ultimabase': minor
---

`f.virtual(output, { lazy: true })` keeps a virtual without `input` out of the default row (D-453): it is computed only when a `select` or an `include` names it, and the row's type leaves it out otherwise, as a relation. A virtual that queries another model no longer runs on every read and write without `select`, server code's included. REST leaves it out of a row read without `select`, and OpenAPI out of the row's `required`; GraphQL, which always selects, does not change.
