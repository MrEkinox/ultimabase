# @ultimabase/sentry

Sentry for UltimaBase. Each model operation, hook, virtual field and function becomes a span of its request's trace, nested under the request and above its SQL; each error the server masks becomes an issue with its correlation id.

```bash
npm i @ultimabase/sentry
```

The plugin reads the application's work into the client `Sentry.init` made:

<!-- examples/sentry/src/app.ts#plugins -->

```ts
export const app = defineApp({
	// Kept in memory, so the example needs no database.
	database: memory(),
	// Reads the application's work into the client Sentry.init made; first,
	// so it stops after the others and reads their errors.
	plugins: [sentryPlugin(), httpPlugin()],
	models: [Post],
	functions: [sendDigest],
})
```

Documentation: [Sentry](https://ultimabase.dev/docs/sentry). The full example, with its tests: [`examples/sentry`](https://github.com/MrEkinox/ultimabase/tree/main/examples/sentry).
