---
'ultimabase': minor
---

`ultimabase` exports `consoleLogger(options?)`, the logger the kernel writes to without a `logger` (D-455). `consoleLogger({ format: 'text' })` writes the readable line on every stream, for a log viewer that parses no JSON; `format: 'json'` writes JSON on every stream; without `format`, it writes text in a terminal and JSON elsewhere, as before. No environment variable chooses the format: `defineApp({ logger: consoleLogger({ format: 'text' }) })`.
