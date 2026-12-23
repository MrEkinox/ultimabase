---
'ultimabase': patch
---

Security: a filter that nests `is` or `isNot` on a `oneOf` wrote its operand once per kind at each level, so a request of 500 bytes could hold the server for seconds or exhaust PostgreSQL's memory. A `where` past 250 such copies is now refused with `INVALID_QUERY`; a filter that names its kind, `{ target: { post: { is: ... } } }`, copies nothing. A write of a caller other than Master nests at most 5,000 rows.
