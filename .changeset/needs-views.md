---
'ultimabase': minor
---

A virtual's `needs` takes a count, exists or aggregate view, and `run` receives its value
as a `select` reads it: a number, a boolean, or the aggregate's value or `null`. The view
is read as the caller and stays out of the row unless the query asks for it; a caller
whose field rule hides the view does not see the virtual, and a live read follows the
view's rows.
