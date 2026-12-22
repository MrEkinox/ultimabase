// GraphQL over WebSocket (D-154): the `graphql-ws` protocol on the GraphQL
// path, each connection one viewer of its caller, its subscriptions live
// reads and its queries and mutations run as over HTTP.
import type { HttpApi, Upgrade } from '@ultimabase/http'
import type { RealtimeApi, Viewer } from '@ultimabase/realtime'
import type {
	DocumentNode,
	ExecutionArgs,
	ExecutionResult,
	GraphQLSchema,
	Source,
	ValidatedExecutionArgs,
	ValidationRule,
} from 'graphql'
import {
	createSourceEventStream,
	executeSubscriptionEvent,
	getOperationAST,
	GraphQLError,
	mapSourceToResponseEvent,
	validateSubscriptionArgs,
} from 'graphql'
import { CloseCode, handleProtocols, makeServer } from 'graphql-ws'
import type { RawData, WebSocket } from 'ws'
import { WebSocketServer } from 'ws'
import type { Caller, Client, Logger } from 'ultimabase'
import { PublicError } from 'ultimabase'
import { logFailure } from 'ultimabase/internal'
import { cookiesOf } from './upgrade-cookies.ts'
import type { formatter } from './errors.ts'
import { shallow } from './errors.ts'
import type { Channel } from './live-stream.ts'
import {
	forgotten,
	LiveEvent,
	lives,
	released,
	SharedResults,
	variablesBelowRoot,
} from './live-stream.ts'
import { inParts } from './parts.ts'
import { ranInPieces } from './pieces.ts'
import type { Context } from './registry.ts'

/** How the GraphQL plugin runs a document, over HTTP as over WebSocket. */
export type Operations = {
	readonly schema: GraphQLSchema
	/** Whether a generated resolver runs every field: `extend` changed none. */
	readonly pure: boolean
	readonly parse: (source: string | Source) => DocumentNode
	readonly rules: (master: boolean) => readonly ValidationRule[]
	readonly validate: (
		document: DocumentNode,
		rules?: readonly ValidationRule[],
	) => readonly GraphQLError[]
	readonly execute: (args: ExecutionArgs) => Promise<ExecutionResult>
	/** The row budget's refusal of a document, none for Master's (D-107). */
	readonly budget: (
		validated: ValidatedExecutionArgs,
	) => GraphQLError | undefined
	readonly context: (caller: Caller, client: Client) => Context
	readonly hideSuggestions: boolean
	readonly format: ReturnType<typeof formatter>
	readonly logger: Logger
}

/** A connection's socket, and its viewer once `connection_init` came. */
type Extra = {
	readonly upgrade: Upgrade
	readonly socket: WebSocket
	viewer?: Viewer
	channel?: Channel
}

/** A client's buffer past which its changes are dropped, and the most it sends us. */
const maxBuffer = 1024 * 1024
/** Between pings; a socket that has not answered the last one is cut. */
const keepAlive = 12_000

// What makes two subscriptions run an event alike, by their contexts: their
// documents may be one (D-268).
const shapes = new WeakMap<object, string>()

// How each socket sends, counted by its channel once it has one.
const sends = new WeakMap<WebSocket, (data: string) => void>()

/** The server failed, which says nothing of the caller: its client tries again. */
const tryAgain = (socket: WebSocket) => {
	socket.close(1013, 'Try again later')
}

/** Closes a socket whose viewer ended, or that never had one (D-278). */
const shut = (socket: WebSocket, viewer: Viewer | undefined) => {
	if (viewer?.failed === true) tryAgain(socket)
	else socket.close(CloseCode.Forbidden, 'Forbidden')
}

/** The socket's channel: what it holds unsent, and when that is written. */
function channelOf(viewer: Viewer, socket: WebSocket): Channel {
	let pending = 0
	const waiters: (() => void)[] = []
	const written = () => {
		pending -= 1
		if (pending > 0) return
		for (const then of waiters.splice(0)) then()
	}
	const parts = inParts(socket)
	sends.set(socket, (data) => {
		pending += 1
		parts.send(data, written)
	})
	return {
		viewer,
		full: () => socket.bufferedAmount + parts.unsent() > maxBuffer,
		drained: (then) => {
			if (pending === 0) then()
			else waiters.push(then)
		},
		shut: () => {
			shut(socket, viewer)
		},
		kept: new Map(),
	}
}

const text = (data: RawData): string =>
	Buffer.concat([data].flat().map((part) => new Uint8Array(part))).toString()

const isLive = (
	value: unknown,
): value is { readonly mode?: unknown; readonly resume?: unknown } =>
	typeof value === 'object' && value !== null

/** The authorization `connection_init` gives, over the upgrade's own. */
function requestOf(upgrade: Upgrade, params: unknown): Request {
	const headers = new Headers(upgrade.request.headers)
	const authorization: unknown =
		typeof params === 'object' && params !== null
			? Reflect.get(params, 'authorization')
			: undefined
	if (typeof authorization === 'string') {
		headers.set('authorization', authorization)
	}
	return new Request(upgrade.request.url, { headers })
}

/**
 * Serves `path`'s WebSocket upgrades with `operations`, each connection read
 * by `realtime`; returns what closes them.
 */
export function serveSockets(
	http: HttpApi,
	path: string,
	realtime: RealtimeApi,
	operations: Operations,
): () => Promise<void> {
	const { schema, logger, format, hideSuggestions } = operations
	const together = new SharedResults()
	const formatted = (errors: readonly GraphQLError[]) =>
		errors.map((error) => {
			const shown = format(error)
			return shown instanceof GraphQLError
				? shown.toJSON()
				: { message: shown.message }
		})
	const server = makeServer<Record<string, unknown> | undefined, Extra>({
		schema,
		onConnect: async (ctx) => {
			const { upgrade, socket } = ctx.extra
			try {
				const request = requestOf(upgrade, ctx.connectionParams)
				const viewer = await realtime.connect(request)
				if (socket.readyState !== socket.OPEN) {
					viewer.close()
					return false
				}
				ctx.extra.viewer = viewer
				ctx.extra.channel = channelOf(viewer, socket)
				return true
			} catch (error) {
				if (!(error instanceof PublicError)) {
					logFailure(logger, error, 'A WebSocket caller was not read.')
					tryAgain(socket)
				}
				return false
			}
		},
		onSubscribe: async (ctx, _, payload) => {
			const { viewer, channel, upgrade, socket } = ctx.extra
			const forbidden = () => {
				shut(socket, viewer)
				return [new GraphQLError('Forbidden')]
			}
			if (viewer === undefined || channel === undefined || viewer.closed) {
				return forbidden()
			}
			// Each operation counts as a request of the address (D-230).
			const retryAfter = await upgrade.limit()
			if (retryAfter !== undefined) {
				return [
					new GraphQLError('Too many requests: try again later.', {
						extensions: { code: 'TOO_MANY_ATTEMPTS', details: { retryAfter } },
					}),
				]
			}
			let document: DocumentNode
			try {
				document = operations.parse(payload.query)
			} catch (error) {
				if (error instanceof GraphQLError) return [error]
				throw error
			}
			// A query or a mutation reads its caller again, as over HTTP; a
			// subscription keeps the viewer's (D-178).
			const operation = getOperationAST(document, payload.operationName)
			const caller =
				operation?.operation === 'subscription'
					? viewer.caller
					: await viewer.identify()
			if (caller === undefined || viewer.closed) return forbidden()
			const master = caller.kind === 'master'
			const refused = operations.validate(document, operations.rules(master))
			if (refused.length > 0) return refused
			const client = {
				address: upgrade.address,
				cookies: cookiesOf(upgrade.request),
			}
			const contextValue = operations.context(caller, client)
			if (operation?.operation === 'subscription') {
				shapes.set(
					contextValue,
					JSON.stringify([
						master,
						payload.operationName,
						payload.query,
						variablesBelowRoot(document, operation, payload.variables),
					]),
				)
			}
			const live: unknown = payload.extensions?.['live']
			const page = isLive(live) && live.mode === 'page'
			const resume = isLive(live) ? live.resume : undefined
			lives.set(contextValue, {
				channel,
				page,
				...(typeof resume === 'string' && { resume }),
			})
			return {
				schema,
				document,
				operationName: payload.operationName,
				variableValues: payload.variables,
				contextValue,
			}
		},
		execute: async (args) => operations.execute(args),
		subscribe: async (args) => {
			const validated = validateSubscriptionArgs({ ...args, hideSuggestions })
			if (!('schema' in validated)) return { errors: shallow(validated) }
			// A live function's rows count as its query's (D-229).
			const refused = operations.budget(validated)
			if (refused !== undefined) return { errors: [refused] }
			const source = await createSourceEventStream(validated)
			if (!(Symbol.asyncIterator in source)) return source
			const { contextValue } = args
			const shape = String(
				isLive(contextValue) ? shapes.get(contextValue) : undefined,
			)
			return mapSourceToResponseEvent(validated, source, async (event) => {
				const { rootValue } = event
				const execute = () => executeSubscriptionEvent(event)
				if (!(rootValue instanceof LiveEvent)) return execute()
				const { pieces, root, shared } = rootValue
				if (!operations.pure) return rootValue.finish(await execute())
				return rootValue.finish(
					await (pieces !== undefined
						? ranInPieces(
								pieces,
								(part) =>
									executeSubscriptionEvent({
										...event,
										rootValue: { root: part },
									}),
								execute,
							)
						: shared
							? together.run(shape, root, execute)
							: execute()),
				)
			})
		},
		onNext: (_ctx, _id, _payload, _args, result) => {
			const { data, errors, extensions } = released(result)
			return {
				...(data === undefined ? {} : { data }),
				...(errors === undefined ? {} : { errors: formatted(errors) }),
				...(extensions === undefined ? {} : { extensions }),
			}
		},
		onError: (_ctx, _id, _payload, errors) => formatted(errors),
	})
	const sockets = new WebSocketServer({
		noServer: true,
		maxPayload: maxBuffer,
		// `ws` honours the threshold only without context takeover (D-266), and
		// a row's change to its many followers is not worth zlib (D-273).
		perMessageDeflate: {
			threshold: 2048,
			serverNoContextTakeover: true,
			clientNoContextTakeover: true,
			// Each socket keeps its compressor: a small one (D-269).
			serverMaxWindowBits: 12,
			zlibDeflateOptions: { memLevel: 5 },
		},
		handleProtocols,
	})
	const beats = new WeakMap<WebSocket, () => void>()
	const opened = (socket: WebSocket, upgrade: Upgrade) => {
		const extra: Extra = { upgrade, socket }
		// A client's bad frame (D-290): `ws` has closed its socket with the right
		// code, and an `error` nobody listens to would stop the whole server.
		socket.on('error', () => undefined)
		let alive = true
		socket.on('pong', () => {
			alive = true
		})
		beats.set(socket, () => {
			if (!alive) return socket.terminate()
			alive = false
			socket.ping()
		})
		const write = (data: string) => {
			if (socket.readyState !== socket.OPEN) return
			const send = sends.get(socket)
			if (send === undefined) socket.send(data)
			else send(data)
		}
		const closed = server.opened(
			{
				protocol: socket.protocol,
				send: async (data) => write(data),
				// A reason can name the client's id, and a frame holds 123 bytes of it.
				close: (code, reason = '') =>
					socket.close(code, Buffer.byteLength(reason) > 123 ? '' : reason),
				// Not counted (D-230): a client that reads no answer is owed no more.
				onPing: (payload) => {
					const full =
						extra.channel?.full() ?? socket.bufferedAmount > maxBuffer
					if (!full) write(JSON.stringify({ type: 'pong', payload }))
				},
				onMessage: (received) => {
					socket.on('message', (data: RawData) => {
						// Closed here, a client may go on sending until it answers.
						if (socket.readyState !== socket.OPEN) return
						received(text(data)).catch((error: unknown) => {
							logFailure(logger, error, 'A WebSocket message failed.')
							socket.close(CloseCode.InternalServerError, 'Internal error')
						})
					})
				},
			},
			extra,
		)
		socket.once('close', (code, reason) => {
			// Completing its subscriptions keeps their lists, which no resume can
			// reach once the socket is gone: they would hold it 10 s more.
			void closed(code, String(reason))
			extra.viewer?.close()
			if (extra.channel !== undefined) forgotten(extra.channel)
		})
	}
	const beating = setInterval(() => {
		for (const socket of sockets.clients) beats.get(socket)?.()
	}, keepAlive)
	beating.unref()
	http.upgrade(
		path,
		(upgrade) => {
			sockets.handleUpgrade(
				upgrade.incoming,
				upgrade.socket,
				upgrade.head,
				(socket) => opened(socket, upgrade),
			)
		},
		// As `closeUpgrades` asks, as during maintenance (D-166).
		{
			close: (code, reason) => {
				for (const socket of sockets.clients) socket.close(code, reason)
			},
		},
	)
	return async () => {
		clearInterval(beating)
		for (const socket of sockets.clients) socket.close(1001, 'Going away')
		await new Promise<void>((done) => {
			sockets.close(() => done())
		})
	}
}
