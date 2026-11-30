# @ultimabase/acl

Per-row rights for UltimaBase. Each row stores who reads it and who writes it: by user, by role, or for the public. A query sees only the rows its caller may read, and writes only those it may write.

```bash
npm i @ultimabase/acl
```

A note is its author's alone, and only writers create one:

<!-- examples/roles-and-acl/src/notes.ts#note -->

```ts
import { ACL, acl } from '@ultimabase/acl'
import { graphql } from '@ultimabase/graphql'
import { hasRole } from '@ultimabase/roles'
import { allow, defineModel } from 'ultimabase'

export const Note = defineModel({
	name: 'Note',
	use: [
		graphql(),
		// A new note is its author's alone: no one else reads or writes it.
		acl({
			default: ({ caller }) =>
				caller.kind === 'user' ? new ACL().allowUser(caller.user) : new ACL(),
		}),
	],
	fields: (f) => ({ title: f.string() }),
}).with({
	// The ACL picks the rows; the rules pick who writes a new note.
	access: {
		read: allow.public,
		create: hasRole('writer'),
		update: allow.public,
		delete: allow.public,
	},
})
```

Documentation: [ACL](https://ultimabase.dev/docs/acl). The full example, with its tests: [`examples/roles-and-acl`](https://github.com/MrEkinox/ultimabase/tree/main/examples/roles-and-acl).
