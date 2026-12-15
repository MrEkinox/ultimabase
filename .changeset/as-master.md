---
'ultimabase': minor
---

`asMaster`, from `ultimabase`, is the options of a query run as Master: `Article.update({ where: { id }, data: { featured: true } }, asMaster)` in place of `{ as: master }`, which keeps working. The object is frozen, so no caller can change it for the others.
