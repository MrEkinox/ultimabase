# @ultimabase/jobs

Jobs for UltimaBase. A run enqueued from a hook is written in the write's transaction, so it exists if and only if the write committed; it can wait a delay, or run on an `every` or `cron` schedule, and is retried until it succeeds.

```bash
npm i @ultimabase/jobs
```

A job, its input validated and stored with each run:

<!-- examples/jobs/src/models.ts#job -->

```ts
// The calls, whose video room closes in a job ten minutes after they end.
import { defineJob } from '@ultimabase/jobs'
import { asMaster, defineModel } from 'ultimabase'
import { z } from 'zod'
import { closeVideoRoom, fetchRoom } from './services.ts'

export const closeRoom = defineJob({
	name: 'closeRoom',
	// Validated when the run is enqueued, and stored with it.
	input: z.object({ room: z.string() }),
	// A run may run twice, after a crash: `id`, the run's, is the key that
	// makes the service close the room once.
	run: ({ input, id }) => {
		closeVideoRoom(input.room, { key: id })
	},
})
```

Documentation: [Jobs](https://ultimabase.dev/docs/jobs). The full example, with its tests: [`examples/jobs`](https://github.com/MrEkinox/ultimabase/tree/main/examples/jobs).
