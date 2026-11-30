# @ultimabase/realtime

Live reads for UltimaBase. A client subscribes to a list or a row, gets it once, then only what changed, under its own read rules, over GraphQL subscriptions or Server-Sent Events.

```bash
npm i @ultimabase/realtime
```

A model listed in realtime's use is live over GraphQL and REST:

<!-- examples/realtime/src/models.ts#task -->

```ts
import { graphql } from '@ultimabase/graphql'
import { realtime } from '@ultimabase/realtime'
import { rest } from '@ultimabase/rest'
import { allow, defineFunction, defineModel } from 'ultimabase'
import { z } from 'zod'

export const Task = defineModel({
	name: 'Task',
	// Live over GraphQL and REST.
	use: [graphql(), rest(), realtime()],
	fields: (f) => ({
		title: f.string(),
		rank: f.number({ integer: true }),
		done: f.boolean({ default: false }),
	}),
}).with({
	// Open to every client, to keep the example on realtime.
	access: allow.public,
	// A live list follows at most 50 tasks; 50 000 by default.
	realtime: { maxLive: 50 },
})
```

Documentation: [Realtime](https://ultimabase.dev/docs/realtime). The full example, with its tests: [`examples/realtime`](https://github.com/MrEkinox/ultimabase/tree/main/examples/realtime).
