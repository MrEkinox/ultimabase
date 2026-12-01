---
'@ultimabase/stripe': minor
---

The Stripe SDK is the application's own: `stripe` is a peer dependency (`^23.1.0`), so the application and the plugin share one copy, and the application can take a fix of the SDK before the plugin moves. npm and pnpm install it by themselves; with Yarn, add `stripe` to the application's dependencies.
