---
'ultimabase': patch
---

A virtual given a read rule, `f.virtual(schema).with({ access })`, is typed optional in the rows a query returns, with or without `select`, as the documentation says of every field a read rule hides: a caller the rule refuses gets a row without it. Its type said it was always there, so `row.rank.toFixed()` compiled and threw for that caller. The GraphQL and REST schemas already served it as nullable.
