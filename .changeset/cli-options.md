---
'ultimabase': patch
---

A command refuses an option of another: `npx ultimabase migrate deploy --check` deployed, and now stops with `'migrate deploy' takes no --check`. `migrate check`, `status`, `deploy` and `reset` refuse a `migrations/schema.json` that is not the last migration's, which a merge finished halfway leaves: the next `migrate create` repeated a change already made. The refusal says which file to delete or restore.
