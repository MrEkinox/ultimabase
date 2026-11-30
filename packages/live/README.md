# @ultimabase/live

The client of `@ultimabase/realtime`: live lists and rows over Server-Sent Events, an Apollo link for GraphQL subscriptions, and a React hook.

```bash
npm i @ultimabase/live
```

A React list that follows every write, and loads more on demand:

<!-- examples/realtime/src/TaskList.tsx#list -->

```tsx
export function TaskList() {
	const { data, fetchMore, fetchingMore } = useLiveSubscription<Tasks>(
		TasksDocument,
		{ variables: { first: 2 } },
	)
	if (data === undefined) return <p>Loading…</p>
	return (
		<>
			<ul>
				{data.tasks.edges.map(({ node }) => (
					<li key={node.id}>{node.title}</li>
				))}
			</ul>
			{data.tasks.pageInfo.hasNextPage && (
				<button disabled={fetchingMore} onClick={() => void fetchMore()}>
					More
				</button>
			)}
		</>
	)
}
```

Documentation: [Realtime](https://ultimabase.dev/docs/realtime). The full example, with its tests: [`examples/realtime`](https://github.com/MrEkinox/ultimabase/tree/main/examples/realtime).
