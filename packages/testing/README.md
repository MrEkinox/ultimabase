# @ultimabase/testing

Test helpers for UltimaBase, with Vitest: an application started before each test on a new in-memory database, callers to run queries as, and the suite a database adapter passes.

```bash
npm i -D @ultimabase/testing
```

Each test reads as the caller it names:

<!-- examples/testing/src/app.test.ts#as-user -->

```ts
// A caller as a session gives it, without signing in.
const ada = { as: asUser({ id: 'ada' }) }
const note = await Note.create({ data: { text: 'Milk' } }, ada)
expect(note.ownerId).toBe('ada')

const grace = { as: asUser({ id: 'grace' }) }
expect(await Note.findMany({}, grace)).toEqual([])
```

Documentation: [Testing](https://ultimabase.dev/docs/testing). The full example, with its tests: [`examples/testing`](https://github.com/MrEkinox/ultimabase/tree/main/examples/testing).
