---
'ultimabase': patch
---

A list, a `json` value or a date that a `beforeCreate` or `beforeUpdate` hook changes in place stays that of its row: `updateMany` gave the same one to every row, and lost what a hook pushed to a list the write also pushes to.
