---
'ultimabase': patch
---

A create spends less time per row: a field without `validate` waits for
nothing, a decimal already at its scale is stored as sent, and ids made in the
same millisecond share their timestamp.
