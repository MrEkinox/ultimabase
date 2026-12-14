---
'@ultimabase/http': patch
---

A json field whose schema's JSON Schema export fails, as zod's does for one `id` given to two schemas, is still served as `JSON`, and startup now warns with the reason: `Audit.details: Duplicate schema id "Role" detected during JSON Schema conversion. … Its transports serve it as JSON.` A schema without an export stays `JSON` without a word. A schema's export error no longer ends with two periods.
