// @vitest-environment happy-dom
// React's hook to a live subscription (D-154): a running server's list
// rendered, grown on the same socket and kept live; refused before it runs.
import { ApolloClient, ApolloLink, InMemoryCache, gql } from '@apollo/client'
import { ErrorLink } from '@apollo/client/link/error'
import { GraphQLWsLink } from '@apollo/client/link/subscriptions'
import { ApolloProvider, skipToken } from '@apollo/client/react'
import type { Client } from 'graphql-ws'
import { createClient } from 'graphql-ws'
import { Window } from 'happy-dom'
import { createElement, useState } from 'react'
import type { Root } from 'react-dom/client'
import { createRoot } from 'react-dom/client'
import { NEVER, of, throwError } from 'rxjs'
import { afterEach, describe, expect, it } from 'vitest'
import { ultimabaseLive } from './apollo.ts'
import { LiveError } from './error.ts'
import type { LiveSubscriptionResult } from './react.ts'
import { useLiveSubscription } from './react.ts'
import type { Running } from './test/server.ts'
import { M, Task, started } from './test/server.ts'

let running: Running | undefined
const roots: Root[] = []
const sockets: Client[] = []
afterEach(async () => {
	for (const root of roots.splice(0)) root.unmount()
	await Promise.all(sockets.splice(0).map(async (socket) => socket.dispose()))
	await running?.stop()
	running = undefined
})

const tasks = gql`
	subscription ($first: Int) {
		tasks(first: $first, orderBy: [{ rank: asc }]) {
			edges {
				node {
					id
					title
				}
			}
		}
	}
`
const searched = gql`
	subscription ($first: Int, $title: String) {
		tasks(
			first: $first
			where: { title: { startsWith: $title } }
			orderBy: [{ rank: asc }]
		) {
			edges {
				node {
					id
					title
				}
			}
		}
	}
`
const fixed = gql`
	subscription {
		tasks(first: 1) {
			edges {
				node {
					id
				}
			}
		}
	}
`

type Rendered = {
	/** The hook's latest result once `done` holds for it. */
	readonly until: (
		done: (result: LiveSubscriptionResult<unknown>) => boolean,
	) => Promise<LiveSubscriptionResult<unknown>>
	readonly results: LiveSubscriptionResult<unknown>[]
	readonly opened: () => number
	readonly cache: InMemoryCache
}

/** Renders `use`, a hook call, under a client of a running server as Ada. */
async function rendered(
	use: () => LiveSubscriptionResult<unknown>,
	links: { readonly above?: ApolloLink; readonly between?: ApolloLink } = {},
): Promise<Rendered> {
	running = await started()
	let opened = 0
	const socket = createClient({
		url: `${running.origin.replace(/^http/, 'ws')}/graphql`,
		connectionParams: { authorization: 'ada' },
		retryAttempts: 0,
		on: {
			connected: () => {
				opened += 1
			},
		},
	})
	sockets.push(socket)
	const cache = new InMemoryCache()
	const client = new ApolloClient({
		link: ApolloLink.from([
			...(links.above ? [links.above] : []),
			ultimabaseLive(),
			...(links.between ? [links.between] : []),
			new GraphQLWsLink(socket),
		]),
		cache,
	})
	const results: LiveSubscriptionResult<unknown>[] = []
	const waiters: (() => void)[] = []
	const Watched = () => {
		results.push(use())
		for (const waiter of waiters.splice(0)) waiter()
		return null
	}
	// A happy-dom element, typed without the DOM library.
	const root = createRoot(new Window().document.createElement('div'))
	roots.push(root)
	root.render(
		createElement(ApolloProvider, { client, children: createElement(Watched) }),
	)
	return {
		until: async (done) => {
			for (;;) {
				const last = results.at(-1)
				if (last !== undefined && done(last)) return last
				await new Promise<void>((woken) => waiters.push(woken))
			}
		},
		results,
		opened: () => opened,
		cache,
	}
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null

/** The titles of the tasks' nodes in a result's data. */
function titles({ data }: LiveSubscriptionResult<unknown>): unknown {
	const list = isRecord(data) ? data['tasks'] : undefined
	const edges = isRecord(list) ? list['edges'] : undefined
	if (!Array.isArray(edges)) return data
	return edges.map((edge: unknown) =>
		isRecord(edge) && isRecord(edge['node']) ? edge['node']['title'] : edge,
	)
}

const showing =
	(...expected: readonly string[]) =>
	(result: LiveSubscriptionResult<unknown>) =>
		JSON.stringify(titles(result)) === JSON.stringify(expected)

describe('useLiveSubscription', () => {
	it('renders a live list, grows it on the same socket and keeps it live', async () => {
		const view = await rendered(() =>
			useLiveSubscription(tasks, { variables: { first: 2 } }),
		)
		const first = await view.until(showing('a', 'b'))
		await first.fetchMore({ first: 1 })
		await view.until(showing('a', 'b', 'c'))
		await Task.create({ data: { title: 'z', rank: 0, owner: 'ada' } }, M)
		const last = await view.until(showing('z', 'a', 'b'))
		expect(last.fetchMore).toBe(first.fetchMore)
		expect(view.opened()).toBe(1)
	})

	it('waits on skipToken, refusing to grow, then follows its options (#448)', async () => {
		const control: { start?: () => void } = {}
		const view = await rendered(() => {
			const [given, setGiven] = useState(false)
			control.start = () => setGiven(true)
			return useLiveSubscription(
				tasks,
				given ? { variables: { first: 2 } } : skipToken,
			)
		})
		const idle = await view.until(({ loading }) => !loading)
		expect(idle.data).toBeUndefined()
		await expect(idle.fetchMore({ first: 1 })).rejects.toMatchObject({
			code: 'BAD_USER_INPUT',
			message: 'fetchMore grows a live subscription once it runs.',
		})
		control.start?.()
		await view.until(showing('a', 'b'))
	})

	it('keeps the last rows in previousData while those of new variables load (#479)', async () => {
		const control: { search?: (title: string) => void } = {}
		const view = await rendered(() => {
			const [title, setTitle] = useState('a')
			control.search = setTitle
			return useLiveSubscription(searched, { variables: { first: 2, title } })
		})
		const first = await view.until(showing('a'))
		expect(view.results[0]).toMatchObject({ previousData: undefined })
		expect(first.previousData).toBe(first.data)
		const before = view.results.length
		control.search?.('b')
		const found = await view.until(showing('b'))
		expect(found.previousData).toBe(found.data)
		const meanwhile = view.results
			.slice(before)
			.filter(({ data }) => data === undefined)
		expect(meanwhile.length).toBeGreaterThan(0)
		for (const { previousData } of meanwhile) {
			expect(previousData).toBe(first.data)
		}
	})

	it('keeps the last rows in previousData on skipToken, however often it renders', async () => {
		const control: { stop?: () => void; again?: () => void } = {}
		const view = await rendered(() => {
			const [stopped, setStopped] = useState(false)
			const [, setTurn] = useState(0)
			control.stop = () => setStopped(true)
			control.again = () => setTurn((turn) => turn + 1)
			return useLiveSubscription(
				tasks,
				stopped ? skipToken : { variables: { first: 2 } },
			)
		})
		const first = await view.until(showing('a', 'b'))
		control.stop?.()
		await view.until(({ data }) => data === undefined)
		const renders = view.results.length
		control.again?.()
		const idle = await view.until(() => view.results.length > renders)
		expect(idle.data).toBeUndefined()
		expect(idle.previousData).toBe(first.data)
	})

	it('passes the link’s refusal of a list whose first is no variable', async () => {
		const view = await rendered(() => useLiveSubscription(fixed))
		const shown = await view.until(({ data }) => data !== undefined)
		await expect(shown.fetchMore()).rejects.toThrow(
			'fetchMore grows a live list: its root field needs first or take from a variable.',
		)
		await view.until(({ fetchingMore }) => !fetchingMore)
	})

	it('adds a page of the first page’s size when no first is asked', async () => {
		const view = await rendered(() =>
			useLiveSubscription(tasks, { variables: { first: 1 } }),
		)
		const first = await view.until(showing('a'))
		await first.fetchMore()
		await view.until(showing('a', 'b'))
		await first.fetchMore()
		await view.until(showing('a', 'b', 'c'))
		expect(view.opened()).toBe(1)
	})

	it('ignores a call during a growth, and says that one runs', async () => {
		const view = await rendered(() =>
			useLiveSubscription(tasks, { variables: { first: 1 } }),
		)
		const first = await view.until(showing('a'))
		expect(first.fetchingMore).toBe(false)
		await Promise.all([first.fetchMore(), first.fetchMore()])
		const grown = await view.until(
			(result) => showing('a', 'b')(result) && !result.fetchingMore,
		)
		expect(titles(grown)).toEqual(['a', 'b'])
		expect(view.results.some(({ fetchingMore }) => fetchingMore)).toBe(true)
	})

	it('refuses a count that is not positive, once the list runs', async () => {
		const view = await rendered(() =>
			useLiveSubscription(tasks, { variables: { first: 1 } }),
		)
		const first = await view.until(showing('a'))
		await expect(first.fetchMore({ first: 0 })).rejects.toThrow(
			'first must be a positive integer.',
		)
	})

	it('hands a growth’s failure to error and onError, the list as it was', async () => {
		const failures: unknown[] = []
		const view = await rendered(() =>
			useLiveSubscription(tasks, {
				variables: { first: 1 },
				onError: (error) => failures.push(error),
			}),
		)
		const first = await view.until(showing('a'))
		// Resolves: the failure is in the result.
		await first.fetchMore({ first: 1000 })
		const refused = await view.until(({ error }) => error !== undefined)
		expect(refused.error?.message).toBe(
			'A connection follows at most 1000 rows.',
		)
		expect(failures).toEqual([refused.error])
		expect(titles(refused)).toEqual(['a'])
		await refused.fetchMore()
		const grown = await view.until(showing('a', 'b'))
		expect(grown.error).toBeUndefined()
		expect(failures).toHaveLength(1)
	})

	it('tells the links above of a refused growth, and onError once', async () => {
		const failures: unknown[] = []
		const linked: unknown[] = []
		const errors = new ErrorLink(({ error, operation }) => {
			linked.push([operation.operationType, error.message])
		})
		const view = await rendered(
			() =>
				useLiveSubscription(tasks, {
					variables: { first: 1 },
					onError: (error) => failures.push(error),
				}),
			{ above: errors },
		)
		const first = await view.until(showing('a'))
		const shown = view.results.length
		await first.fetchMore({ first: 1000 })
		const refused = await view.until(({ error }) => error !== undefined)
		const message = 'A connection follows at most 1000 rows.'
		expect(linked).toEqual([['subscription', message]])
		expect(failures).toEqual([expect.any(LiveError)])
		expect(refused.error).toBe(failures[0])
		// The rows never blink, and stay live.
		await Task.create({ data: { title: 'z', rank: 0, owner: 'ada' } }, M)
		await view.until(showing('z'))
		const since = view.results.slice(shown)
		expect(since.filter(({ data }) => data === undefined)).toEqual([])
		expect(linked).toHaveLength(1)
	})

	it('goes on loading when a growth is refused before the first rows', async () => {
		let reads = 0
		const refusing = new ApolloLink(() => {
			reads += 1
			return reads === 2
				? of({ errors: [{ message: 'A connection follows at most 1 row.' }] })
				: NEVER
		})
		const view = await rendered(
			() => useLiveSubscription(tasks, { variables: { first: 1 } }),
			{ between: refusing },
		)
		await expect.poll(() => reads).toBe(1)
		const first = await view.until(() => true)
		await first.fetchMore({ first: 1 })
		const refused = await view.until(({ error }) => error !== undefined)
		expect(refused.loading).toBe(true)
		expect(refused.error).toBeInstanceOf(LiveError)
		expect(refused.data).toBeUndefined()
		expect(reads).toBe(3)
	})

	it('tells of a message’s own errors as Apollo does', async () => {
		const failures: unknown[] = []
		const partial = new ApolloLink(() =>
			of({
				data: { tasks: { edges: [] } },
				errors: [{ message: 'A field failed.' }],
				extensions: { live: { revision: 1 } },
			}),
		)
		const view = await rendered(
			() =>
				useLiveSubscription(tasks, {
					variables: { first: 1 },
					onError: (error) => failures.push(error),
				}),
			{ between: partial },
		)
		const failed = await view.until(({ error }) => error !== undefined)
		expect(failed.error?.message).toBe('A field failed.')
		expect(failed.data).toBeUndefined()
		expect(failures).toEqual([failed.error])
	})

	it('forgets a growth’s failure once the subscription restarts', async () => {
		const view = await rendered(() =>
			useLiveSubscription(tasks, { variables: { first: 1 } }),
		)
		const first = await view.until(showing('a'))
		await first.fetchMore({ first: 1000 })
		const refused = await view.until(({ error }) => error !== undefined)
		refused.restart()
		const again = await view.until(
			(result) => showing('a')(result) && !result.loading && !result.error,
		)
		expect(again.error).toBeUndefined()
	})

	it('tells of a subscription that fails during a growth once', async () => {
		const failures: unknown[] = []
		let subscribed = 0
		const closing = new ApolloLink((operation, forward) => {
			subscribed += 1
			return subscribed === 1
				? forward(operation)
				: throwError(() => new Error('The socket closed.'))
		})
		const view = await rendered(
			() =>
				useLiveSubscription(tasks, {
					variables: { first: 1 },
					onError: (error) => failures.push(error),
				}),
			{ between: closing },
		)
		const first = await view.until(showing('a'))
		await first.fetchMore()
		const failed = await view.until(
			({ error, fetchingMore }) => error !== undefined && !fetchingMore,
		)
		expect(failed.error?.message).toBe('The socket closed.')
		expect(failed.data).toBeUndefined()
		expect(failed.previousData).toBe(first.data)
		expect(failures).toEqual([failed.error])
	})

	it('keeps no list in the cache, unless asked another policy', async () => {
		const held = await rendered(() =>
			useLiveSubscription(tasks, { variables: { first: 1 } }),
		)
		await held.until(showing('a'))
		expect(held.cache.extract()['ROOT_SUBSCRIPTION']).toBeUndefined()
		await running?.stop()
		const cached = await rendered(() =>
			useLiveSubscription(tasks, {
				variables: { first: 1 },
				fetchPolicy: 'cache-first',
			}),
		)
		await cached.until(showing('a'))
		expect(cached.cache.extract()['ROOT_SUBSCRIPTION']).toBeDefined()
	})
})
