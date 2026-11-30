# @ultimabase/maintenance

Maintenance for UltimaBase. While it is on, every server answers each request and WebSocket upgrade with 503 `MAINTENANCE` and `Retry-After`, and closes the sockets open with 1012; Master's requests still pass.

```bash
npm i @ultimabase/maintenance
```

The plugin, turned on and off with its key:

<!-- examples/maintenance/src/app.ts#plugins -->

```ts
import { graphqlPlugin } from '@ultimabase/graphql'
import { httpPlugin } from '@ultimabase/http'
import { maintenancePlugin } from '@ultimabase/maintenance'
import { defineApp, memory } from 'ultimabase'
import { Post } from './models.ts'

export const app = defineApp({
	database: memory(),
	masterKey: 'dev-master-key',
	plugins: [
		httpPlugin(),
		graphqlPlugin(),
		maintenancePlugin({
			retryAfter: 120_000,
			key: 'dev-maintenance-key',
			initial: 'unlocked',
		}),
	],
	models: [Post],
})
```

Documentation: [Maintenance](https://ultimabase.dev/docs/maintenance). The full example, with its tests: [`examples/maintenance`](https://github.com/MrEkinox/ultimabase/tree/main/examples/maintenance).
