---
'ultimabase': patch
---

Security: an `update` rule whose filter comes back to its own model through a relation, such as `{ project: { tasks: { every: { closed: false } } } }`, is checked again on the row the update leaves. A user could take a row out of such a rule.
