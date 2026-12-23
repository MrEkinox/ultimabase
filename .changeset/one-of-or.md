---
'ultimabase': patch
---

A filter on every kind of a `oneOf` (`target: { is: … }`) keeps the `OR` written beside it. The `OR` was dropped, in a query, in a read rule and in a `deleteMany`, which then reached more rows than asked.
