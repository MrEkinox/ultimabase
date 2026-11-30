# @ultimabase/auth

Authentication for UltimaBase. It declares the user model, keeps the sessions, and gives each request its caller: the user its session names. A sign-in plugin, as `@ultimabase/password`, adds the way to sign in.

```bash
npm i @ultimabase/auth
```

The user model, with the rules on who reads and changes a user:

<!-- examples/password-sign-in/src/user.ts#user -->

```ts
import { defineUser, isAuthenticated, isSelf } from '@ultimabase/auth'
import { graphql } from '@ultimabase/graphql'
import { password } from '@ultimabase/password'
import { allow } from 'ultimabase'
import { Post } from './models.ts'

export const User = defineUser({
	name: 'User',
	use: [graphql(), password()],
	fields: (f) => ({
		name: f.string(),
		// Only the server makes an editor: no client writes this field.
		editor: f.boolean({ default: false }).with({ access: allow.readOnly }),
		posts: f.many(() => Post, { inverse: 'author' }),
	}),
}).with({
	// Signed-in users read each other's names; each user changes their own.
	access: { read: isAuthenticated, update: isSelf },
})
```

Documentation: [Authentication](https://ultimabase.dev/docs/auth). The full example, with its tests: [`examples/password-sign-in`](https://github.com/MrEkinox/ultimabase/tree/main/examples/password-sign-in).
