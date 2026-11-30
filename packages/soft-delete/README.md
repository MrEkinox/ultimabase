# @ultimabase/soft-delete

Soft delete for UltimaBase. A deleted row gets a `deletedAt` date and leaves every ordinary read; the model's trash still finds it, and restores it.

```bash
npm i @ultimabase/soft-delete
```

A model with a trash, its unique title given back by a deleted post:

<!-- examples/soft-delete/src/models.ts#post -->

```ts
import { graphql } from '@ultimabase/graphql'
import { softDelete } from '@ultimabase/soft-delete'
import { allow, defineModel } from 'ultimabase'

export const Post = defineModel({
	name: 'Post',
	// Adds `deletedAt`, `Post.trash` and `Post.restore`.
	use: [graphql(), softDelete()],
	fields: (f) => ({ title: f.string() }),
	// A title is unique among the kept posts: a deleted one gives it back.
	indexes: [{ fields: ['title'], unique: true, where: { deletedAt: null } }],
	// Open to every client, to keep the example on soft delete.
}).with({ access: allow.public })
```

Documentation: [Soft delete](https://ultimabase.dev/docs/soft-delete). The full example, with its tests: [`examples/soft-delete`](https://github.com/MrEkinox/ultimabase/tree/main/examples/soft-delete).
