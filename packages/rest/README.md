# @ultimabase/rest

A REST API generated from the models and the functions, served by `@ultimabase/http`. It is the GraphQL API in HTTP's grammar: the same names, operators and answers.

```bash
npm i @ultimabase/rest
```

REST and GraphQL served side by side, within limits:

<!-- examples/rest/src/app.ts#plugins -->

```ts
plugins: [
	httpPlugin(),
	restPlugin({
		// A request nests 4 levels at most; 10 by default.
		maxDepth: 4,
		// It returns 2 000 rows at most, each list times the lists above
		// it; 20 000 by default.
		maxRows: 2000,
		// /api/openapi.json kept in production too, for a gateway; off
		// there by default.
		openapi: true,
	}),
	graphqlPlugin(),
],
```

Documentation: [REST](https://ultimabase.dev/docs/rest). The full example, with its tests: [`examples/rest`](https://github.com/MrEkinox/ultimabase/tree/main/examples/rest).
