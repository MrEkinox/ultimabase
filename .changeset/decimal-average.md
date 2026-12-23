---
'ultimabase': patch
---

`memory()` averages a decimal field exactly, as PostgreSQL does. It went through a floating-point number, wrong past 15 digits.
