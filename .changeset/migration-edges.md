---
'@ultimabase/postgres': patch
---

Fix migrations at their edges. The hint of a renamed field that also became
optional or required now carries that change: following it left a required
column in the database, or an optional one, that no command reported. A sync or
a deploy whose connection finds no schema is refused instead of waiting
forever. Also fixed: a relation's column taken by a number field, or the
reverse; a model or a field named `constructor`; a partial unique key whose
condition names a field that changes type; and the file named when the
connection is lost outside a transaction. An index over columns the table
already has is created first, so that its build no longer blocks reads.
