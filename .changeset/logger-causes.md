---
'ultimabase': patch
---

The default logger, `consoleLogger`, writes an error's `code` and the errors behind it, its `cause` and an `AggregateError`'s `errors` (D-499): under the stack in text, as `causes` in JSON. A database that refuses connections logged an `AggregateError` without a message, and nothing else. The error's other properties stay out, as they may hold a row's values.
