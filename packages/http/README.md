# @ultimabase/http

The HTTP server of an UltimaBase application. GraphQL, REST, auth and files mount their routes on it, and the application adds its own with Hono; each route reads its caller and acts as it.

```bash
npm i @ultimabase/http
```

A route of your own, reading as its caller:

<!-- examples/http/src/routes.ts#routes -->

```ts
import { routes, validate } from '@ultimabase/http'
import { PublicError } from 'ultimabase'
import { z } from 'zod'
import { Order } from './models.ts'

export const shop = routes()

// A route reads as its caller: the order's read rule applies.
shop.get('/orders/:id/receipt', async (c) => {
	const where = { id: c.req.param('id') }
	const order = await Order.findUnique({ where }, { as: c.var.caller })
	if (order === null) throw new PublicError('NOT_FOUND', 'No such order.')
	return c.text(
		`Order ${order.id}: ${order.total} EUR, ${order.paid ? 'paid' : 'due'}.`,
	)
})
```

Documentation: [HTTP](https://ultimabase.dev/docs/http). The full example, with its tests: [`examples/http`](https://github.com/MrEkinox/ultimabase/tree/main/examples/http).
