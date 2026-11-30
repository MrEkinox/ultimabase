# @ultimabase/graphql

A GraphQL API generated from the models and the functions, served by `@ultimabase/http`. Each request runs as its caller, under the models' access rules, within limits on depth and rows.

```bash
npm i @ultimabase/graphql
```

A model listed in GraphQL's use gets its queries, mutations and types:

<!-- examples/graphql/src/models.ts#post -->

```ts
import { graphql } from '@ultimabase/graphql'
import { allow, defineModel } from 'ultimabase'

export const Post = defineModel({
	name: 'Post',
	use: [graphql()],
	fields: (f) => ({
		title: f.string(),
		slug: f.string({ unique: true }),
		status: f.enumOf(['draft', 'published'], { default: 'draft' }),
		likes: f.number({ integer: true, default: 0 }),
		author: f.one(() => Person),
		revisions: f.many(() => Revision, { inverse: 'post' }),
	}),
	// A client asks for 20 posts at most in one list.
}).with({ access: allow.public, graphql: { maxTake: 20 } })
```

Documentation: [GraphQL](https://ultimabase.dev/docs/graphql). The full example, with its tests: [`examples/graphql`](https://github.com/MrEkinox/ultimabase/tree/main/examples/graphql).
