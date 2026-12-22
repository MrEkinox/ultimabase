// Live reads over Server-Sent Events (D-154): a live model's list and row URL
// with `Accept: text/event-stream` send the read as `event: data`, then what
// changed as `event: live`, gzipped when the client takes it, within the
// limits, and end with the read, with their caller and with the application.
import { httpPlugin } from '@ultimabase/http'
import { realtime, realtimePlugin } from '@ultimabase/realtime'
import type {
	LiveHandle,
	LiveMessage,
	Realtime,
	RealtimeApi,
	RealtimeOptions,
	Viewer,
} from '@ultimabase/realtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type {
	Adapter,
	Caller,
	Identity,
	Logger,
	PluginTypes,
	Read,
} from 'ultimabase'
import {
	PublicError,
	allow,
	defineApp,
	defineFunction,
	defineModel,
	definePlugin,
	master,
	memory,
} from 'ultimabase'
import type { RestOptions } from './index.ts'
import { rest, restPlugin } from './index.ts'
import { wantsEvents } from './live.ts'
import type { Sink } from './streams.ts'
import { follow } from './streams.ts'
import { acceptsGzip, eventsTo } from './sse.ts'

const M = { as: master }

const idOf = (caller: Caller): string =>
	caller.kind === 'user' ? caller.user.id : ''

let failing = false
let held: Promise<void> | undefined
/** What reading a caller waits for. */
let identifying: Promise<void> | undefined

const Project = defineModel({
	name: 'Project',
	use: [rest()],
	fields: (f) => ({
		name: f.string(),
		tasks: f.many(() => Task, { inverse: 'project' }),
	}),
}).with({ access: allow.readOnly })

/** A user reads their own tasks. */
const Task = defineModel({
	name: 'Task',
	use: [rest(), realtime()],
	fields: (f) => ({
		title: f.string(),
		rank: f.number({ integer: true }),
		owner: f.string(),
		project: f.one(() => Project, { optional: true }),
	}),
}).with({
	access: {
		read: ({ caller, where }) =>
			caller.kind === 'master' || where({ owner: idOf(caller) }),
	},
	rest: { maxTake: 3 },
	hooks: {
		beforeFind: async ({ caller }) => {
			if (caller.kind === 'master') return
			if (failing) throw new Error('Broken.')
			await held
		},
	},
})

const Note = defineModel({
	name: 'Note',
	use: [rest()],
	fields: (f) => ({ text: f.string() }),
}).with({ access: allow.readOnly })

let breaking: Error | undefined
/** The caller's tasks ranked above `above`, followed live (D-154). */
const above = defineFunction({
	name: 'above',
	query: true,
	use: [rest(), realtime()],
	input: z.object({ rank: z.number() }),
	output: z.array(z.string()),
	run: async ({ caller, input }) => {
		if (breaking !== undefined) throw breaking
		const tasks = await Task.findMany(
			{ where: { rank: { gt: input.rank } }, orderBy: { rank: 'asc' } },
			{ as: caller },
		)
		return tasks.map((task) => task.title)
	},
}).with({ access: allow.public, realtime: { debounce: 10 } })
/** Not live. */
const plain = defineFunction({
	name: 'plain',
	query: true,
	use: [rest()],
	output: z.number(),
	run: async () => 1,
}).with({ access: allow.public })

const whoAmI = defineFunction({
	name: 'whoAmI',
	query: true,
	output: z.string().nullable(),
	run: async ({ caller }) => (caller.kind === 'user' ? caller.user.id : null),
}).with({ access: allow.public })

const errors: unknown[] = []
let listening = ''
const logger: Logger = {
	info: (first: string | object) => {
		if (typeof first === 'string' && first.startsWith('Listening on')) {
			listening = first.replace(/^Listening on (.*)\.$/, '$1')
		}
	},
	warn: () => undefined,
	error: (first: string | object, message?: string) => {
		errors.push(message ?? first)
	},
	child: () => logger,
}

const revoked = new Set<string>()
/** The requests a caller was read from, in order. */
const identifiedFrom: Request[] = []
interface Sessions extends PluginTypes {
	readonly name: 'sessions'
}
/** A request's `authorization` is its user's id. */
const sessions = definePlugin<Sessions>({
	name: 'sessions',
	manifest: {
		name: 'sessions',
		version: '1.0.0',
		peerDependencies: { ultimabase: '*' },
	},
	// A plugin's query, which realtime makes live only by name (D-362).
	functions: () => [whoAmI],
	identify: async (request): Promise<Identity | undefined> => {
		identifiedFrom.push(request)
		await identifying
		const id = request.headers.get('authorization')
		if (id === null || revoked.has(id)) return undefined
		return { kind: 'user', user: { id } }
	},
})

let stop: (() => Promise<void>) | undefined
const opened: AbortController[] = []
afterEach(async () => {
	for (const controller of opened.splice(0)) controller.abort()
	await stop?.()
	stop = undefined
	errors.length = 0
	revoked.clear()
	identifiedFrom.length = 0
	failing = false
	breaking = undefined
	held = undefined
	identifying = undefined
})

type Options = {
	readonly rest?: RestOptions
	/** `false` leaves realtime out, and the live model with it. */
	readonly realtime?: RealtimeOptions | false
	readonly database?: Adapter
}

/** Starts the application; returns its API's URL. */
async function started(options: Options = {}): Promise<string> {
	const app = defineApp({
		database: options.database ?? memory(),
		plugins: [
			httpPlugin({ port: 0 }),
			...(options.realtime === false ? [] : [realtimePlugin(options.realtime)]),
			restPlugin(options.rest),
			sessions.plugin(),
		],
		models: options.realtime === false ? [Note] : [Task, Project, Note],
		functions: options.realtime === false ? [plain] : [above, plain],
		masterKey: 'secret',
		logger,
	})
	await app.start()
	stop = async () => app.stop()
	return `${listening}/api`
}

/** Ada's three tasks and Bob's one. */
async function seeded(): Promise<readonly string[]> {
	const ids: string[] = []
	for (const [rank, title, owner] of [
		[1, 'a', 'ada'],
		[2, 'b', 'ada'],
		[3, 'c', 'ada'],
		[1, 'x', 'bob'],
	] as const) {
		const task = await Task.create({ data: { title, rank, owner } }, M)
		ids.push(task.id)
	}
	return ids
}

/** A query string: each string as is, any other value as JSON (D-129). */
const qs = (params: { readonly [name: string]: unknown }): string =>
	`?${new URLSearchParams(
		Object.entries(params).map(([name, value]): [string, string] => [
			name,
			typeof value === 'string' ? value : JSON.stringify(value),
		]),
	).toString()}`

type Event = {
	readonly event: string
	readonly data: unknown
	readonly id?: number
}

type Stream = {
	readonly response: Response
	/** The next event, or `undefined` once the stream ended. */
	readonly next: () => Promise<Event | undefined>
	/** The next raw text the server sent. */
	readonly raw: () => Promise<string>
	/** Leaves, as a closed tab does. */
	readonly leave: () => void
	/** The token of the `resume` event `next` read past, if any. */
	readonly token: () => string | undefined
}

/** An SSE request of `url`, as Ada unless `headers` say otherwise. */
async function streaming(
	url: string,
	headers: Record<string, string> = {},
): Promise<Stream> {
	const controller = new AbortController()
	opened.push(controller)
	const response = await fetch(url, {
		headers: { accept: 'text/event-stream', authorization: 'ada', ...headers },
		signal: controller.signal,
	})
	const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader()
	let buffer = ''
	let token: string | undefined
	const raw = async () => {
		const read = await reader?.read()
		return read === undefined || read.done ? '' : read.value
	}
	const next = async (): Promise<Event | undefined> => {
		for (;;) {
			const end = buffer.indexOf('\n\n')
			if (end >= 0) {
				const block = buffer.slice(0, end)
				buffer = buffer.slice(end + 2)
				const fields = new Map(
					block
						.split('\n')
						.filter((line) => !line.startsWith(':'))
						.map((line): [string, string] => {
							const at = line.indexOf(': ')
							return [line.slice(0, at), line.slice(at + 2)]
						}),
				)
				const event = fields.get('event')
				if (event === undefined) continue
				const id = fields.get('id')
				const data: unknown = JSON.parse(fields.get('data') ?? 'null')
				if (event === 'resume' && typeof data === 'string') {
					token = data
					continue
				}
				return { event, data, ...(id !== undefined && { id: Number(id) }) }
			}
			const more = await raw()
			if (more === '') return undefined
			buffer += more
		}
	}
	return {
		response,
		next,
		raw,
		leave: () => controller.abort(),
		token: () => token,
	}
}

/** A JSON response's status and body. */
async function answered(
	url: string,
	headers: Record<string, string> = {},
): Promise<{ readonly status: number; readonly body: unknown }> {
	const response = await fetch(url, {
		headers: { accept: 'text/event-stream', authorization: 'ada', ...headers },
	})
	return { status: response.status, body: await response.json() }
}

const revision: unknown = expect.any(Number)
const cursor: unknown = expect.any(String)
const anId: unknown = expect.any(String)
const asMaster = { 'x-ultimabase-master-key': 'secret' }
const ranked = {
	orderBy: [{ rank: 'asc' }],
	select: { id: true, title: true },
}

describe('a live list', () => {
	it('sends its window, then only what changed', async () => {
		const api = await started()
		const [a = '', b = ''] = await seeded()
		const stream = await streaming(
			`${api}/tasks${qs({ ...ranked, first: 2, totalCount: true })}`,
		)
		expect(stream.response.headers.get('content-type')).toBe(
			'text/event-stream; charset=utf-8',
		)
		const first = await stream.next()
		expect(first).toEqual({
			event: 'data',
			id: revision,
			data: {
				edges: [
					{ cursor, node: { id: a, title: 'a' } },
					{ cursor, node: { id: b, title: 'b' } },
				],
				pageInfo: {
					hasNextPage: true,
					hasPreviousPage: false,
					startCursor: cursor,
					endCursor: cursor,
				},
				totalCount: 3,
			},
		})
		const zed = await Task.create(
			{ data: { title: 'z', rank: 0, owner: 'ada' } },
			M,
		)
		const second = await stream.next()
		expect(second).toEqual({
			event: 'live',
			id: (first?.id ?? 0) + 1,
			data: {
				revision: (first?.id ?? 0) + 1,
				changes: [
					{ remove: b, gone: false },
					{ upsert: { cursor, node: { id: zed.id, title: 'z' } }, after: null },
				],
				totalCount: 4,
				pageInfo: {
					hasNextPage: true,
					hasPreviousPage: false,
					startCursor: cursor,
					endCursor: cursor,
				},
			},
		})
		await Task.update({ where: { id: a }, data: { title: 'A' } }, M)
		expect(await stream.next()).toEqual({
			event: 'live',
			id: revision,
			data: {
				revision,
				changes: [
					{ upsert: { cursor, node: { id: a, title: 'A' } }, after: zed.id },
				],
			},
		})
	})

	it('follows a count alone, first 0, with no row (D-226)', async () => {
		const reads: Read[] = []
		const database = memory()
		const find = database.find.bind(database)
		database.find = async (read) => {
			reads.push(read)
			return find(read)
		}
		const api = await started({ database })
		await seeded()
		reads.length = 0
		const stream = await streaming(
			`${api}/tasks${qs({ first: 0, totalCount: true })}`,
		)
		const empty = { startCursor: null, endCursor: null }
		const first = await stream.next()
		expect(first).toEqual({
			event: 'data',
			id: revision,
			data: {
				edges: [],
				pageInfo: { hasNextPage: true, hasPreviousPage: false, ...empty },
				totalCount: 3,
			},
		})
		const tasks = reads.filter((read) => read.model === 'Task')
		// The window reads the sort keys of 2 rows, and no node; a seeded row
		// whose change comes in late is read by its id.
		const windows = tasks.filter(({ take }) => take !== undefined)
		expect(new Set(windows.map(({ take }) => take))).toStrictEqual(new Set([2]))
		const byId = tasks.filter(({ take }) => take === undefined)
		expect(
			byId.filter(({ where }) => where?.['id'] === undefined),
		).toStrictEqual([])
		await Task.create({ data: { title: 'z', rank: 0, owner: 'ada' } }, M)
		expect(await stream.next()).toEqual({
			event: 'live',
			id: revision,
			data: { revision, changes: [], totalCount: 4 },
		})
	})

	it('is the rows themselves under list pagination', async () => {
		const api = await started({ rest: { pagination: 'list' } })
		const [, b = ''] = await seeded()
		const stream = await streaming(`${api}/tasks${qs({ ...ranked, take: 2 })}`)
		expect(await stream.next()).toEqual({
			event: 'data',
			id: revision,
			data: [
				{ id: anId, title: 'a' },
				{ id: b, title: 'b' },
			],
		})
		const zed = await Task.create(
			{ data: { title: 'z', rank: 0, owner: 'ada' } },
			M,
		)
		expect(await stream.next()).toEqual({
			event: 'live',
			id: revision,
			data: {
				revision,
				changes: [
					{ remove: b, gone: false },
					{ upsert: { id: zed.id, title: 'z' }, after: null },
				],
			},
		})
	})

	it('in page mode, sends its whole window each time', async () => {
		const api = await started({ rest: { pagination: 'list' } })
		const [a = ''] = await seeded()
		const stream = await streaming(
			`${api}/tasks${qs({ ...ranked, take: 2, mode: 'page' })}`,
		)
		await stream.next()
		await Task.update({ where: { id: a }, data: { title: 'A' } }, M)
		expect(await stream.next()).toEqual({
			event: 'data',
			id: revision,
			data: [
				{ id: a, title: 'A' },
				{ id: anId, title: 'b' },
			],
		})
	})

	it('of Master without first follows take rows', async () => {
		const api = await started()
		await seeded()
		const stream = await streaming(`${api}/tasks${qs(ranked)}`, asMaster)
		const sent = await stream.next()
		expect(sent?.data).toEqual(
			expect.objectContaining({
				edges: ['a', 'x', 'b', 'c'].map((title) => ({
					cursor,
					node: { id: anId, title },
				})),
			}),
		)
	})

	it('sends an error, then ends, when the engine closes it', async () => {
		const api = await started()
		await seeded()
		// Its rows' read is planned once (D-195); its count runs `beforeFind`
		// on each flush, and fails.
		const stream = await streaming(
			`${api}/tasks${qs({ ...ranked, totalCount: true })}`,
		)
		await stream.next()
		failing = true
		await Task.create({ data: { title: 'z', rank: 0, owner: 'ada' } }, M)
		expect(await stream.next()).toEqual({
			event: 'error',
			data: { code: 'INTERNAL', message: 'The live read closed.' },
		})
		expect(await stream.next()).toBeUndefined()
	})

	it('ends, without an error, once its caller is no longer the same', async () => {
		const api = await started({ realtime: { refresh: 20 } })
		await seeded()
		const stream = await streaming(`${api}/tasks${qs(ranked)}`)
		await stream.next()
		revoked.add('ada')
		expect(await stream.next()).toBeUndefined()
	})

	it('ends when the application stops', async () => {
		const api = await started()
		const stream = await streaming(`${api}/tasks`)
		await stream.next()
		await stop?.()
		stop = undefined
		expect(await stream.next()).toBeUndefined()
	})

	it('follows nothing once its client left during its first read', async () => {
		const api = await started({ realtime: { refresh: 20 } })
		let release: (() => void) | undefined
		held = new Promise((done) => {
			release = done
		})
		const controller = new AbortController()
		const response = fetch(`${api}/tasks`, {
			headers: { accept: 'text/event-stream', authorization: 'ada' },
			signal: controller.signal,
		})
		await new Promise((done) => setTimeout(done, 20))
		controller.abort()
		await expect(response).rejects.toThrow('This operation was aborted')
		// The server sees its client leave a few milliseconds later.
		await new Promise((done) => setTimeout(done, 100))
		release?.()
		await waited(100)
		const { length } = identifiedFrom
		await waited(100)
		// An open viewer reads its caller every 20 ms.
		expect(identifiedFrom).toHaveLength(length)
		expect(errors).toEqual([])
	})

	it('follows nothing for a client that left before it opened', async () => {
		const api = await started({ realtime: { refresh: 20 } })
		let release: (() => void) | undefined
		identifying = new Promise((done) => {
			release = done
		})
		const controller = new AbortController()
		const response = fetch(`${api}/tasks`, {
			headers: { accept: 'text/event-stream', authorization: 'ada' },
			signal: controller.signal,
		})
		await vi.waitFor(() => expect(identifiedFrom).toHaveLength(1))
		controller.abort()
		await expect(response).rejects.toThrow('This operation was aborted')
		await waited(100)
		release?.()
		await waited(100)
		const { length } = identifiedFrom
		await waited(100)
		expect(identifiedFrom).toHaveLength(length)
	})

	it('answers a HEAD without following anything', async () => {
		const api = await started({ realtime: { refresh: 20 } })
		const response = await fetch(`${api}/tasks`, {
			method: 'HEAD',
			headers: { accept: 'text/event-stream', authorization: 'ada' },
		})
		expect(response.status).toBe(200)
		expect(response.headers.get('content-type')).toBe('application/json')
		const { length } = identifiedFrom
		await waited(100)
		expect(identifiedFrom).toHaveLength(length)
	})
})

const waited = async (ms: number) =>
	new Promise((done) => {
		setTimeout(done, ms)
	})

/** The token of Ada's first two tasks, read live, then left. */
async function left(api: string): Promise<string> {
	const stream = await streaming(`${api}/tasks${qs({ ...ranked, first: 2 })}`)
	await stream.next()
	stream.leave()
	// The server sees its client leave a few milliseconds later.
	await waited(100)
	const token = stream.token()
	if (token === undefined) throw new Error('No resume token.')
	return token
}

/** The first event of `url`'s stream, and the token it carries. */
async function begun(url: string, headers: Record<string, string> = {}) {
	const stream = await streaming(url, headers)
	const { event } = (await stream.next()) ?? {}
	return { event, token: stream.token() }
}

describe('a resumed live list', () => {
	it('reads its caller from a request that its closed connection left', async () => {
		const api = await started({ realtime: { refresh: 20 } })
		await seeded()
		await left(api)
		identifiedFrom.length = 0
		// The kept list reads its caller again every 20 ms.
		await waited(60)
		expect(identifiedFrom.length).toBeGreaterThan(0)
		// The client's own request holds its connection, closed (D-311).
		expect(identifiedFrom.filter(({ signal }) => signal.aborted)).toEqual([])
	})

	it('sends what changed since its client left, then only its new rows', async () => {
		const api = await started()
		const [a = '', b = '', c = ''] = await seeded()
		const token = await left(api)
		await Task.update({ where: { id: a }, data: { title: 'A' } }, M)
		// The change reaches the kept list after the engine's 50 ms.
		await waited(150)
		const stream = await streaming(
			`${api}/tasks${qs({ ...ranked, first: 3, resume: token })}`,
		)
		expect(await stream.next()).toEqual({
			event: 'live',
			id: revision,
			data: {
				revision,
				changes: [
					{ upsert: { cursor, node: { id: a, title: 'A' } }, after: null },
				],
			},
		})
		// Its token came first, the same.
		expect(stream.token()).toBe(token)
		expect(await stream.next()).toEqual({
			event: 'live',
			id: revision,
			data: {
				revision,
				changes: [
					{ upsert: { cursor, node: { id: c, title: 'c' } }, after: b },
				],
				pageInfo: {
					hasNextPage: false,
					hasPreviousPage: false,
					startCursor: cursor,
					endCursor: cursor,
				},
			},
		})
	})

	it('holds no more than its window costs, then sends it whole (D-312)', async () => {
		const api = await started()
		const [a = '', b = ''] = await seeded()
		const token = await left(api)
		for (const [id, title] of [
			[a, 'A1'],
			[b, 'B1'],
			[a, 'A2'],
		] as const) {
			await Task.update({ where: { id }, data: { title } }, M)
			// Each change reaches the kept list after the engine's 50 ms.
			await waited(120)
		}
		const stream = await streaming(
			`${api}/tasks${qs({ ...ranked, first: 2, resume: token })}`,
		)
		// Past one change, the window comes whole, not what it held.
		expect(await stream.next()).toMatchObject({
			event: 'data',
			data: {
				edges: [
					{ node: { id: a, title: 'A2' } },
					{ node: { id: b, title: 'B1' } },
				],
			},
		})
		expect(stream.token()).toBe(token)
	})

	it('moves its cursors as its first and last rows go, holding no rows (D-253)', async () => {
		const api = await started()
		const [a = '', b = '', c = ''] = await seeded()
		const stream = await streaming(`${api}/tasks${qs({ ...ranked, first: 3 })}`)
		const first = JSON.stringify(await stream.next())
		const cursors = first.match(/"cursor":"[^"]+"/g) ?? []
		const [, middle = '', end = ''] = cursors.map((at) => at.slice(10, -1))
		await Task.delete({ where: { id: a } }, M)
		expect(await stream.next()).toMatchObject({
			data: { pageInfo: { startCursor: middle, endCursor: end } },
		})
		await Task.delete({ where: { id: c } }, M)
		expect(await stream.next()).toMatchObject({
			data: { pageInfo: { startCursor: middle, endCursor: middle } },
		})
		await Task.delete({ where: { id: b } }, M)
		expect(await stream.next()).toMatchObject({
			data: { pageInfo: { startCursor: null, endCursor: null } },
		})
	})

	it('is taken from a stream the server has not seen its client leave', async () => {
		const api = await started()
		const [, b = '', c = ''] = await seeded()
		const before = await streaming(`${api}/tasks${qs({ ...ranked, first: 2 })}`)
		await before.next()
		const token = before.token() ?? ''
		const stream = await streaming(
			`${api}/tasks${qs({ ...ranked, first: 3, resume: token })}`,
		)
		expect(await before.next()).toBeUndefined()
		expect(await stream.next()).toEqual({
			event: 'live',
			id: revision,
			data: {
				revision,
				changes: [
					{ upsert: { cursor, node: { id: c, title: 'c' } }, after: b },
				],
				pageInfo: {
					hasNextPage: false,
					hasPreviousPage: false,
					startCursor: cursor,
					endCursor: cursor,
				},
			},
		})
		expect(stream.token()).toBe(token)
	})

	it('sends its window whole when its client missed what its cut connection took (D-324)', async () => {
		const api = await started()
		const [a = '', b = ''] = await seeded()
		const before = await streaming(`${api}/tasks${qs({ ...ranked, first: 2 })}`)
		const shown = await before.next()
		const token = before.token() ?? ''
		await Task.update({ where: { id: a }, data: { title: 'A' } }, M)
		// Written to the connection, which its client cut before reading it.
		expect(await before.next()).toMatchObject({ event: 'live' })
		const stream = await streaming(
			`${api}/tasks${qs({ ...ranked, first: 2, resume: token })}`,
			{ 'last-event-id': String(shown?.id) },
		)
		expect(await before.next()).toBeUndefined()
		expect(await stream.next()).toMatchObject({
			event: 'data',
			data: {
				edges: [
					{ node: { id: a, title: 'A' } },
					{ node: { id: b, title: 'b' } },
				],
			},
		})
		expect(stream.token()).toBe(token)
	})

	it('sends only what changed when its client saw what it was sent', async () => {
		const api = await started()
		const [a = '', b = ''] = await seeded()
		const before = await streaming(`${api}/tasks${qs({ ...ranked, first: 2 })}`)
		await before.next()
		const token = before.token() ?? ''
		await Task.update({ where: { id: a }, data: { title: 'A' } }, M)
		const seen = await before.next()
		const stream = await streaming(
			`${api}/tasks${qs({ ...ranked, first: 2, resume: token })}`,
			{ 'last-event-id': String(seen?.id) },
		)
		expect(await before.next()).toBeUndefined()
		await Task.update({ where: { id: b }, data: { title: 'B' } }, M)
		expect(await stream.next()).toMatchObject({
			event: 'live',
			id: (seen?.id ?? 0) + 1,
			data: { changes: [{ upsert: { node: { id: b, title: 'B' } } }] },
		})
	})

	it('starts afresh as another read, token or user', async () => {
		const api = await started()
		const [a = ''] = await seeded()
		const token = await left(api)
		const another: unknown = expect.toSatisfy(
			(other: unknown) => typeof other === 'string' && other !== token,
		)
		const fresh = { event: 'data', token: another }
		for (const params of [
			{ ...ranked, orderBy: [{ rank: 'desc' }], first: 2, resume: token },
			{ ...ranked, first: 1, resume: token },
			{ ...ranked, first: 2, resume: 'unknown' },
		]) {
			expect(await begun(`${api}/tasks${qs(params)}`)).toEqual(fresh)
		}
		expect(await begun(`${api}/tasks/${a}${qs({ resume: token })}`)).toEqual({
			event: 'data',
			token: undefined,
		})
		const same = `${api}/tasks${qs({ ...ranked, first: 2, resume: token })}`
		// Another user starts afresh, leaving the kept list to its own user.
		expect(await begun(same, { authorization: 'bob' })).toEqual(fresh)
		const resumed = await streaming(same)
		await Task.update({ where: { id: a }, data: { title: 'A' } }, M)
		expect(await resumed.next()).toMatchObject({ event: 'live' })
		expect(resumed.token()).toBe(token)
	})

	it('leaves an open stream to its user, whoever else sends its token (D-350)', async () => {
		const api = await started()
		const [a = ''] = await seeded()
		const open = await streaming(`${api}/tasks${qs({ ...ranked, first: 2 })}`)
		await open.next()
		const token = open.token() ?? ''
		for (const first of [1, 2]) {
			const url = `${api}/tasks${qs({ ...ranked, first, resume: token })}`
			expect(await begun(url, { authorization: 'bob' })).toMatchObject({
				event: 'data',
			})
		}
		// Another read of its own user leaves it too.
		const desc = { ...ranked, orderBy: [{ rank: 'desc' }], first: 2 }
		await begun(`${api}/tasks${qs({ ...desc, resume: token })}`)
		await Task.update({ where: { id: a }, data: { title: 'A' } }, M)
		expect(await open.next()).toMatchObject({
			event: 'live',
			data: { changes: [{ upsert: { node: { id: a, title: 'A' } } }] },
		})
	})

	it('grows past maxTake', async () => {
		const api = await started()
		const [, b = '', c = ''] = await seeded()
		const token = await left(api)
		const stream = await streaming(
			`${api}/tasks${qs({ ...ranked, first: 4, resume: token })}`,
		)
		expect(await stream.next()).toMatchObject({
			event: 'live',
			data: {
				changes: [{ upsert: { node: { id: c, title: 'c' } }, after: b }],
			},
		})
		expect(stream.token()).toBe(token)
	})

	it('stops at its limit, says so, and stays live', async () => {
		const api = await started({ realtime: { maxLive: 2 } })
		const [a = ''] = await seeded()
		const token = await left(api)
		const stream = await streaming(
			`${api}/tasks${qs({ ...ranked, first: 3, resume: token })}`,
		)
		expect(await stream.next()).toMatchObject({
			event: 'live',
			data: { revision: 2, changes: [] },
		})
		await Task.update({ where: { id: a }, data: { title: 'A' } }, M)
		expect(await stream.next()).toMatchObject({
			event: 'live',
			data: { changes: [{ upsert: { node: { id: a, title: 'A' } } }] },
		})
		expect(stream.token()).toBe(token)
	})

	it('opens at its limit when the list it grew is gone', async () => {
		const api = await started({ realtime: { maxLive: 2 } })
		await seeded()
		const stream = await streaming(
			`${api}/tasks${qs({ ...ranked, first: 3, resume: 'gone' })}`,
		)
		expect(await stream.next()).toMatchObject({
			event: 'data',
			data: { pageInfo: { hasNextPage: false } },
		})
	})

	it('is refused past its connection, with it, and kept as it was', async () => {
		const api = await started({ realtime: { maxConnectionRows: 2 } })
		const [a = ''] = await seeded()
		const token = await left(api)
		const resumed = qs({ ...ranked, first: 3, resume: token })
		const { status, body } = await answered(`${api}/tasks${resumed}`)
		expect(status).toBe(400)
		expect(body).toMatchObject({
			code: 'VALIDATION_FAILED',
			message: 'A connection follows at most 2 rows.',
		})
		await Task.update({ where: { id: a }, data: { title: 'A' } }, M)
		const stream = await streaming(
			`${api}/tasks${qs({ ...ranked, first: 2, resume: token })}`,
		)
		expect(await stream.next()).toMatchObject({
			event: 'live',
			data: { changes: [{ upsert: { node: { id: a, title: 'A' } } }] },
		})
		expect(stream.token()).toBe(token)
	})

	it('starts afresh when its caller left while it grew', async () => {
		const api = await started({ realtime: { refresh: 20 } })
		await seeded()
		const token = await left(api)
		let release: (() => void) | undefined
		held = new Promise((done) => {
			release = done
		})
		const pending = streaming(
			`${api}/tasks${qs({ ...ranked, first: 3, resume: token })}`,
		)
		await waited(20)
		revoked.add('ada')
		await waited(100)
		release?.()
		const stream = await pending
		expect(await stream.next()).toMatchObject({ event: 'data' })
		expect(stream.token()).not.toBe(token)
	})

	it('is no longer kept once the application stops', async () => {
		const api = await started()
		await seeded()
		await left(api)
		await stop?.()
		stop = undefined
		expect(errors).toEqual([])
	})
})

describe('a live row', () => {
	it('sends the row each time it changes, and null once gone', async () => {
		const api = await started()
		const [a = ''] = await seeded()
		const stream = await streaming(
			`${api}/tasks/${a}${qs({ select: { title: true } })}`,
		)
		expect(await stream.next()).toEqual({
			event: 'data',
			id: revision,
			data: { title: 'a' },
		})
		await Task.update({ where: { id: a }, data: { title: 'A' } }, M)
		expect(await stream.next()).toEqual({
			event: 'data',
			id: revision,
			data: { title: 'A' },
		})
		await Task.delete({ where: { id: a } }, M)
		expect(await stream.next()).toEqual({
			event: 'data',
			id: revision,
			data: null,
		})
	})
})

describe('a live function', () => {
	it('sends its result each time it changes', async () => {
		const api = await started()
		await seeded()
		const stream = await streaming(`${api}/functions/above${qs({ rank: 1 })}`)
		expect(await stream.next()).toEqual({
			event: 'data',
			id: 1,
			data: ['b', 'c'],
		})
		await Task.updateMany({ where: { title: 'b' }, data: { title: 'B' } }, M)
		expect(await stream.next()).toEqual({
			event: 'data',
			id: 2,
			data: ['B', 'c'],
		})
	})

	it('sends the public error it fails with, then ends', async () => {
		const api = await started()
		await seeded()
		const stream = await streaming(`${api}/functions/above${qs({ rank: 1 })}`)
		await stream.next()
		breaking = new PublicError('NOT_FOUND', 'No such board.')
		await Task.updateMany({ where: { title: 'b' }, data: { title: 'B' } }, M)
		expect(await stream.next()).toEqual({
			event: 'error',
			data: { code: 'NOT_FOUND', message: 'No such board.' },
		})
		expect(await stream.next()).toBeUndefined()
	})

	it('masks any other error, which it logs', async () => {
		const api = await started()
		await seeded()
		const stream = await streaming(`${api}/functions/above${qs({ rank: 1 })}`)
		await stream.next()
		breaking = new Error('Secret.')
		await Task.updateMany({ where: { title: 'b' }, data: { title: 'B' } }, M)
		expect(await stream.next()).toEqual({
			event: 'error',
			data: {
				code: 'INTERNAL',
				message: 'Internal error.',
				correlationId: anId,
			},
		})
		expect(errors).toEqual(['A live function failed.'])
	})

	it('is refused, with its details, when its first run fails', async () => {
		const api = await started()
		breaking = new PublicError('VALIDATION_FAILED', 'Bad.', {
			details: { issues: [] },
		})
		const { status, body } = await answered(
			`${api}/functions/above${qs({ rank: 1 })}`,
		)
		expect({ status, body }).toMatchObject({
			body: { code: 'VALIDATION_FAILED', details: { issues: [] } },
		})
	})

	it('is refused unless it is live', async () => {
		const api = await started()
		expect(await answered(`${api}/functions/plain`)).toEqual({
			status: 400,
			body: {
				code: 'BAD_USER_INPUT',
				message: 'plain is not live: list realtime() in its use.',
			},
		})
	})

	it('is refused, for a plugin’s, unless realtime names it', async () => {
		const api = await started()
		expect(await answered(`${api}/functions/whoAmI`)).toEqual({
			status: 400,
			body: {
				code: 'BAD_USER_INPUT',
				message:
					"sessions.whoAmI is not live: name it in realtime's liveFunctions.",
			},
		})
	})

	it('is refused without the realtime plugin', async () => {
		const api = await started({ realtime: false })
		const { status } = await answered(`${api}/functions/plain`)
		expect(status).toBe(400)
	})
})

/** A task, its project and its tasks, their projects and theirs. */
const nestedWith = (tasks: object) => ({
	project: {
		include: {
			tasks: { first: 3, include: { project: { include: { tasks } } } },
		},
	},
})

describe('the live reads', () => {
	it('are the live models’ only', async () => {
		const api = await started()
		expect(await answered(`${api}/notes`)).toEqual({
			status: 400,
			body: {
				code: 'BAD_USER_INPUT',
				message: 'Note is not live: list realtime() in its use.',
			},
		})
	})

	it('are not served without the realtime plugin', async () => {
		const api = await started({ realtime: false })
		const { status } = await answered(`${api}/notes/x`)
		expect(status).toBe(400)
	})

	it('take a window from the top of its order', async () => {
		const api = await started()
		const refused = [
			[{ after: 'x' }, "Unknown query parameter 'after'"],
			[{ totalCount: 1 }, 'totalCount must be true or false.'],
			[{ mode: 'all' }, 'mode must be page.'],
			[{ first: 50_001 }, 'first is over 50000, the most a live list follows.'],
		] as const
		for (const [params, message] of refused) {
			const { status, body } = await answered(`${api}/tasks${qs(params)}`)
			expect(status).toBe(400)
			expect(JSON.stringify(body)).toContain(message)
		}
	})

	it('follow more rows than maxTake, which bounds page mode only', async () => {
		const api = await started()
		await seeded()
		const stream = await streaming(`${api}/tasks${qs({ ...ranked, first: 4 })}`)
		expect(await stream.next()).toMatchObject({
			event: 'data',
			data: { edges: ['a', 'b', 'c'].map((title) => ({ node: { title } })) },
		})
	})

	it('in page mode, follow at most maxTake rows, even as Master', async () => {
		const api = await started()
		const { body } = await answered(
			`${api}/tasks${qs({ first: 4, mode: 'page' })}`,
			asMaster,
		)
		expect(JSON.stringify(body)).toContain(
			'first is at most 3 on Task in page mode.',
		)
	})

	it('nest at most maxDepth levels, and reach live models only', async () => {
		const api = await started({ rest: { maxDepth: 1 } })
		const include = qs({ include: { project: true } })
		for (const path of ['tasks', 'tasks/x']) {
			const deep = await answered(`${api}/${path}${include}`)
			expect(deep.status).toBe(400)
			expect(JSON.stringify(deep.body)).toContain('nested 2 levels deep')
		}
		const reached = await answered(`${api}/tasks${include}`, asMaster)
		expect(reached.status).toBe(400)
		expect(JSON.stringify(reached.body)).toContain('Project')
	})

	it('refuse a row that reads more than 50 times maxRows (D-480)', async () => {
		const api = await started({ rest: { maxRows: 1 } })
		// 1 + 1 + 4 + 4 + 4 x 4 = 26, then 4 x 4 x 2 more.
		const deep = {
			first: 3,
			include: { project: { include: { tasks: { first: 0 } } } },
		}
		for (const path of ['tasks', 'tasks/x']) {
			const { status, body } = await answered(
				`${api}/${path}${qs({ include: nestedWith(deep) })}`,
			)
			expect(status).toBe(400)
			expect(JSON.stringify(body)).toContain(
				'The request reads more than 50 rows, the one past each page included.',
			)
			// Under it, refused for what it reaches instead.
			const under = await answered(
				`${api}/${path}${qs({ include: nestedWith({ first: 3 }) })}`,
			)
			expect(JSON.stringify(under.body)).toContain('Project')
		}
	})

	it('are gzipped when the client takes gzip, flushed after each event', async () => {
		const api = await started()
		const zipped = await streaming(`${api}/tasks`, {
			'accept-encoding': 'gzip',
		})
		expect(zipped.response.headers.get('content-encoding')).toBe('gzip')
		expect(await zipped.next()).toEqual(
			expect.objectContaining({ event: 'data' }),
		)
		const identity = await streaming(`${api}/tasks`, {
			'accept-encoding': 'identity',
		})
		expect(identity.response.headers.get('content-encoding')).toBeNull()
		expect(await identity.next()).toEqual(
			expect.objectContaining({ event: 'data' }),
		)
	})

	it('send a comment every 12 s', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
		try {
			const api = await started()
			const stream = await streaming(`${api}/tasks`, {
				'accept-encoding': 'identity',
			})
			await stream.next()
			vi.advanceTimersByTime(12_000)
			expect(await stream.raw()).toBe(':\n\n')
		} finally {
			vi.useRealTimers()
		}
	})
})

describe('acceptsGzip', () => {
	it('reads an Accept-Encoding header', () => {
		expect(acceptsGzip(null)).toBe(false)
		expect(acceptsGzip('br, GZIP')).toBe(true)
		expect(acceptsGzip('gzip;q=0.5')).toBe(true)
		expect(acceptsGzip('gzip;q=0')).toBe(false)
		expect(acceptsGzip('deflate')).toBe(false)
	})
})

describe('eventsTo', () => {
	it('ends at once for a client that left before it', async () => {
		const signal = AbortSignal.abort()
		const closed = vi.fn<() => void>()
		eventsTo(new Request('http://localhost/', { signal }), closed)
		await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce())
	})

	it('is full past 1 MiB the client did not take, until it takes it', async () => {
		let closed = 0
		const events = eventsTo(new Request('http://localhost/'), () => {
			closed += 1
		})
		events.send('data', 'x'.repeat(2 * 1024 * 1024))
		expect(events.full()).toBe(true)
		const drained = new Promise<void>((done) => events.drained(done))
		const text = events.response.text()
		await drained
		expect(events.full()).toBe(false)
		events.end()
		expect((await text).length).toBeGreaterThan(2 * 1024 * 1024)
		expect(closed).toBe(1)
	})

	it('runs what waits for a drain at once when nothing is held', () => {
		const events = eventsTo(new Request('http://localhost/'), () => undefined)
		let ran = false
		events.drained(() => {
			ran = true
		})
		events.end()
		expect(ran).toBe(true)
	})
})

describe('wantsEvents', () => {
	it('reads an Accept header', () => {
		expect(wantsEvents(new Request('http://localhost/'))).toBe(false)
		const asking = { headers: { accept: 'text/event-stream' } }
		expect(wantsEvents(new Request('http://localhost/', asking))).toBe(true)
		const head = { ...asking, method: 'HEAD' }
		expect(wantsEvents(new Request('http://localhost/', head))).toBe(false)
	})
})

interface Keeping extends PluginTypes {
	readonly name: 'keeping'
	readonly requires: Realtime
}
let kept: RealtimeApi | undefined
const keeping = definePlugin<Keeping>({
	name: 'keeping',
	manifest: {
		name: 'keeping',
		version: '1.0.0',
		peerDependencies: { ultimabase: '*' },
	},
	requires: { realtime: realtimePlugin },
	api: ({ plugins }) => {
		kept = plugins.realtime
	},
})

/** A viewer of a running application. */
async function viewer(): Promise<Viewer> {
	const app = defineApp({
		database: memory(),
		plugins: [realtimePlugin(), keeping.plugin()],
		models: [],
	})
	await app.start()
	stop = async () => app.stop()
	if (kept === undefined) throw new Error('No realtime API.')
	return kept.connect(new Request('http://localhost/'))
}

type Fake = {
	readonly sink: Sink
	full: boolean
	readonly sent: string[]
	readonly drains: (() => void)[]
	ended: number
}

function fake(): Fake {
	const state: Fake = {
		full: false,
		sent: [],
		drains: [],
		ended: 0,
		sink: {
			send: (event, data) => {
				state.sent.push(`${event} ${JSON.stringify(data)}`)
			},
			full: () => state.full,
			drained: (then) => {
				state.drains.push(then)
			},
			end: () => {
				state.ended += 1
			},
		},
	}
	return state
}

const shape = { fields: [], sorted: 0 }
const reset = (at: number): LiveMessage => ({
	kind: 'reset',
	revision: at,
	rows: [],
	hasMore: false,
})
const changes = (at: number): LiveMessage => ({
	kind: 'changes',
	revision: at,
	changes: [],
})
const ignored = (): void => undefined

describe('follow', () => {
	it('drops changes while the buffer is full, until the window comes again', async () => {
		const seen = await viewer()
		const state = fake()
		let resent = 0
		let send: (message: LiveMessage) => void = ignored
		const handle: LiveHandle = {
			grow: async () => undefined,
			resend: async () => {
				resent += 1
			},
			close: () => undefined,
		}
		await follow(
			state.sink,
			seen,
			shape,
			async (_, taking) => {
				send = taking
				return handle
			},
			(sink) => (message) => sink.send(message.kind, message.revision),
		)
		send(reset(1))
		state.full = true
		send(changes(2))
		send(changes(3))
		expect(state.drains).toHaveLength(1)
		state.full = false
		state.drains[0]?.()
		expect(resent).toBe(1)
		send(reset(4))
		send(changes(5))
		expect(state.sent).toEqual(['reset 1', 'reset 4', 'changes 5'])
	})

	it("sends a big window's changes through a full buffer, no window again", async () => {
		const seen = await viewer()
		const state = fake()
		let send: (message: LiveMessage) => void = ignored
		await follow(
			state.sink,
			seen,
			shape,
			async (_, taking) => {
				send = taking
				return {
					grow: async () => undefined,
					resend: async () => undefined,
					close: () => undefined,
				}
			},
			(sink) => (message) => sink.send(message.kind, message.revision),
		)
		send({
			kind: 'reset',
			revision: 1,
			rows: Array.from({ length: 10 }, (_, index) => ({ id: `${index}` })),
			hasMore: false,
		})
		state.full = true
		send({
			kind: 'changes',
			revision: 2,
			changes: [{ remove: '1', gone: true }],
		})
		expect(state.drains).toHaveLength(0)
		expect(state.sent).toEqual(['reset 1', 'changes 2'])
	})

	it('drops rows and values too while the buffer is full, and waits once', async () => {
		const seen = await viewer()
		const state = fake()
		let resent = 0
		let send: (message: LiveMessage) => void = ignored
		await follow(state.sink, seen, shape, async (_, taking) => {
			send = taking
			return {
				grow: async () => undefined,
				resend: async () => {
					resent += 1
				},
				close: () => undefined,
			}
		})
		send({ kind: 'value', revision: 1, value: 'a' })
		state.full = true
		for (let at = 2; at <= 4; at += 1) {
			send({ kind: 'row', revision: at, row: null })
			send({ kind: 'value', revision: at, value: 'b' })
		}
		expect(state.sent).toEqual(['data "a"'])
		expect(state.drains).toHaveLength(1)
		state.full = false
		state.drains[0]?.()
		expect(resent).toBe(1)
		send({ kind: 'value', revision: 5, value: 'c' })
		expect(state.sent).toEqual(['data "a"', 'data "c"'])
	})

	it('asks for the window once open when the buffer filled before', async () => {
		const seen = await viewer()
		const state = fake()
		let resent = 0
		await follow(state.sink, seen, shape, async (_, send) => {
			state.full = true
			send({ kind: 'row', revision: 1, row: null })
			state.drains[0]?.()
			return {
				grow: async () => undefined,
				resend: async () => {
					resent += 1
				},
				close: () => undefined,
			}
		})
		expect(resent).toBe(1)
	})

	it('ends without an error once its viewer closed', async () => {
		const seen = await viewer()
		const state = fake()
		let send: (message: LiveMessage) => void = ignored
		await follow(state.sink, seen, shape, async (_, taking) => {
			send = taking
			return {
				grow: async () => undefined,
				resend: async () => undefined,
				close: () => undefined,
			}
		})
		seen.close()
		send({ kind: 'closed' })
		expect(state.sent).toEqual([])
		expect(state.ended).toBe(1)
	})
})
