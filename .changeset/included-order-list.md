---
'ultimabase': patch
---

The `orderBy` of an included relation takes a list in the types too, as the
documentation says and as a request already could:
`include: { books: { orderBy: [{ pages: 'asc' }, { title: 'asc' }] } }`.
TypeScript refused it.
