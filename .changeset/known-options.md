---
'ultimabase': patch
---

A field builder and an index refuse an option they do not take: `f.one(() => User, { optional: true, onDelte: 'cascade' })` compiled, started and did nothing of what it said. It now stops the start with the field, the option and the ones the builder takes. If your application stops there after the update, correct the option or remove it: it had no effect.
