# @ultimabase/roles

Roles for UltimaBase: users get roles, such as `writer` or `team`, roles hold other roles, and the access rule `hasRole` asks whether a caller has one.

```bash
npm i @ultimabase/roles
```

The role model, its members and the roles it inherits:

<!-- examples/roles-and-acl/src/models.ts#role -->

```ts
import { defineUser } from '@ultimabase/auth'
import { graphql } from '@ultimabase/graphql'
import { password } from '@ultimabase/password'
import { defineRole } from '@ultimabase/roles'
import { allow } from 'ultimabase'

// Each role has a unique name, its members, and the roles it inherits.
export const Role = defineRole({
	name: 'Role',
	members: () => User,
	use: [graphql()],
	// Clients read the roles; the server gives them.
}).with({ access: allow.readOnly })
```

Documentation: [Roles](https://ultimabase.dev/docs/roles). The full example, with its tests: [`examples/roles-and-acl`](https://github.com/MrEkinox/ultimabase/tree/main/examples/roles-and-acl).
