// An open live read over Server-Sent Events (D-154), ended with its client,
// its caller or the application. A live list whose client left is kept 10 s,
// what it sends held, so that the same user's request with its token takes
// it back, grown, even before the server saw it leave. A live list's first
// event is its token.
import { randomUUID } from 'node:crypto'
import { Backlog, run } from '@ultimabase/http/internal'
import type {
	LiveHandle,
	LiveMessage,
	RealtimeApi,
	Viewer,
} from '@ultimabase/realtime'
import type { Logger } from 'ultimabase'
import type { Shape } from './shapes.ts'
import { shaped } from './shapes.ts'
import type { Events } from './sse.ts'
import { eventsTo } from './sse.ts'

/**
 * The realtime engine, what ends each open stream, the kept lists, and what
 * keeps each open list as if its client left, by token.
 */
export type Live = {
	readonly realtime: RealtimeApi
	readonly streams: Set<() => void>
	readonly kept: Map<string, Kept>
	readonly open: Map<string, Opened>
	readonly logger: Logger
}

/** Where a live read writes: an open stream of events, its response aside. */
export type Sink = Omit<Events, 'response'>

type Changed = Exclude<
	LiveMessage,
	{ readonly kind: 'closed' | 'row' | 'value' }
>
/** What a live list's messages write. */
export type Write = (message: Changed) => void

/** A live read to open, given the viewer and what takes its messages. */
export type Open = (
	viewer: Viewer,
	send: (message: LiveMessage) => void,
) => Promise<LiveHandle>

/** A live list: what writes it, what read it is, its rows, and its token. */
export type Listed = {
	readonly write: (sink: Sink) => Write
	readonly signature: string
	readonly first: number
	readonly resume: string | undefined
}

/** A sink that writes to its stream, or holds what it is sent while none. */
type Relay = Sink & {
	readonly to: (sink: Sink) => void
	/** Holds what it is sent from now on; `ended` runs if it ends. */
	readonly park: (ended: () => void) => void
	/** A resume takes it: what it holds from now on is for its client. */
	readonly taken: () => void
	/** The revision of the last message written to a client. */
	readonly sent: () => number
	/**
	 * Drops what it holds: the window comes whole to its next client, by
	 * `again` unless a drop already waits for it.
	 */
	readonly stale: (again: () => void) => void
}

type Stream = {
	readonly viewer: Viewer
	readonly relay: Relay
	readonly keep: Keep | undefined
	readonly signature: string
	handle?: LiveHandle
	/** Whether its client left before its first read. */
	ended: boolean
}

type Keep = { readonly token: string; first: number }

/** A list whose client is still there, and what ends its request. */
type Opened = { readonly stream: Stream; readonly end: () => void }

/** A list whose client left, until a resume takes it or its time is up. */
export type Kept = {
	readonly stream: Stream
	readonly handle: LiveHandle
	readonly keep: Keep
	/** Takes it out, still open. */
	readonly take: () => void
	readonly discard: () => void
}

/** How long a list whose client left waits for a resume. */
const keptFor = 10_000

/**
 * What a viewer reads its caller from: `request` without its connection,
 * which a kept list would hold, closed, with its response (D-311).
 */
const detached = (request: Request): Request =>
	new Request(request.url, { headers: request.headers })
const nothing = (): void => undefined

/**
 * A list's sink, which holds what is sent while no client takes it. It is
 * full while parked, so that what it holds costs no more than the window
 * (D-312).
 */
function relayOf(): Relay {
	let current: Sink | undefined
	let parked = false
	let ended = nothing
	const held: (readonly [string, unknown, number | undefined])[] = []
	let behind: (() => void) | undefined
	let sent = 0
	const write = (sink: Sink, event: string, data: unknown, id?: number) => {
		sink.send(event, data, id)
		sent = id ?? sent
	}
	return {
		send: (event, data, id) => {
			if (current === undefined) held.push([event, data, id])
			else write(current, event, data, id)
		},
		full: () => current?.full() ?? parked,
		drained: (then) => {
			if (current === undefined) {
				// The window comes whole to the next client, after what was held.
				held.length = 0
				behind = then
			} else current.drained(then)
		},
		end: () => {
			if (current === undefined) ended()
			else current.end()
		},
		to: (sink) => {
			current = sink
			for (const [event, data, id] of held.splice(0)) {
				write(sink, event, data, id)
			}
			const then = behind
			behind = undefined
			if (then !== undefined) sink.drained(then)
		},
		park: (then) => {
			current = undefined
			parked = true
			ended = then
		},
		taken: () => {
			parked = false
		},
		sent: () => sent,
		stale: (again) => {
			held.length = 0
			behind ??= again
		},
	}
}

/**
 * Follows the read `open` starts into `sink`; a list's changes go through
 * `list`. Past what a full buffer takes, messages are dropped until the engine
 * sends the window again. A closing error is sent as it comes: its read made it
 * public.
 */
export async function follow(
	sink: Sink,
	viewer: Viewer,
	shape: Shape,
	open: Open,
	list?: (sink: Sink) => Write,
): Promise<LiveHandle> {
	const writes = list?.(sink)
	let handle: LiveHandle | undefined
	const backlog = new Backlog()
	let dropping = false
	let owed = false
	const send = (message: LiveMessage) => {
		if (message.kind === 'closed') {
			if (message.error !== undefined) sink.send('error', message.error)
			// A viewer closes when its caller changed: the client reconnects.
			else if (!viewer.closed) {
				sink.send('error', {
					code: 'INTERNAL',
					message: 'The live read closed.',
				})
			}
			return sink.end()
		}
		// Past that, every message is dropped until the client drains: one resend
		// then brings it the current state.
		if (dropping) return
		if (!backlog.takes(sink.full(), message)) {
			dropping = true
			sink.drained(() => {
				dropping = false
				if (handle === undefined) owed = true
				else void handle.resend()
			})
			return
		}
		if (message.kind === 'value') {
			return sink.send('data', message.value, message.revision)
		}
		if (message.kind !== 'row') return writes?.(message)
		const { row, revision } = message
		sink.send('data', row && shaped(row, shape), revision)
	}
	handle = await open(viewer, send)
	if (owed) void handle.resend()
	return handle
}

/** Keeps `stream`'s list once its client left, until a resume takes it. */
function park(live: Live, stream: Stream, handle: LiveHandle, keep: Keep) {
	const take = () => {
		stream.relay.taken()
		clearTimeout(timer)
		live.kept.delete(keep.token)
		live.streams.delete(discard)
	}
	const discard = () => {
		take()
		handle.close()
		stream.viewer.close()
	}
	const timer = setTimeout(discard, keptFor)
	timer.unref()
	stream.relay.park(discard)
	live.streams.add(discard)
	live.kept.set(keep.token, { stream, handle, keep, take, discard })
}

/**
 * `request`'s stream of events, which `stream` writes to from now on; the
 * list is kept once the client leaves, unless the stream was ended.
 */
function eventsFor(
	live: Live,
	request: Request,
	stream: Stream,
): { readonly response: Response; readonly finish: () => void } {
	let over = false
	let left = false
	const leave = () => {
		if (left) return
		left = true
		live.streams.delete(finish)
		const { viewer, handle, keep } = stream
		if (keep !== undefined) live.open.delete(keep.token)
		if (over || handle === undefined || keep === undefined || viewer.closed) {
			stream.ended = true
			handle?.close()
			return viewer.close()
		}
		park(live, stream, handle, keep)
	}
	const events = eventsTo(request, leave)
	const finish = () => {
		over = true
		events.end()
	}
	live.streams.add(finish)
	if (stream.keep !== undefined) {
		// A resume may come before the server sees this client leave.
		const end = () => {
			leave()
			events.end()
		}
		live.open.set(stream.keep.token, { stream, end })
		// First, before what a kept list held.
		events.send('resume', stream.keep.token)
	}
	stream.relay.to({ ...events, end: finish })
	return { response: events.response, finish }
}

/** The list `list.resume` keeps, as the same read of the same user, grown. */
async function resumed(
	live: Live,
	request: Request,
	list: Listed,
): Promise<Response | undefined> {
	const token = list.resume ?? ''
	const found = (live.open.get(token) ?? live.kept.get(token))?.stream
	// Another read, or another user's, leaves the list as it is (D-154).
	if (
		found?.signature !== list.signature ||
		!(await live.realtime.sameUser(found.viewer, detached(request)))
	) {
		return undefined
	}
	live.open.get(token)?.end()
	const kept = live.kept.get(token)
	if (kept === undefined) return undefined
	const { stream, handle, keep } = kept
	if (list.first < keep.first) return undefined
	// Out first, so that neither its time nor another request takes it.
	kept.take()
	// The kept read follows this request's caller; another user ends it.
	if (!(await stream.viewer.adopt(detached(request)))) {
		kept.discard()
		return undefined
	}
	// Grown while held: refused past a limit, it stays kept as it was (D-186).
	try {
		if (list.first > keep.first) {
			await run(async () => handle.grow(list.first - keep.first))
		}
	} catch (error) {
		park(live, stream, handle, keep)
		throw error
	}
	// Its caller changed while it grew: this request opens a list of its own.
	if (stream.viewer.closed) return undefined
	keep.first = list.first
	// What its client last saw: short of what was written to it, as when the
	// server wrote to a connection already cut, it gets the window whole (D-324).
	const seen = request.headers.get('last-event-id')
	if (seen !== null && Number(seen) !== stream.relay.sent()) {
		stream.relay.stale(() => void handle.resend())
	}
	return eventsFor(live, request, stream).response
}

/** What a realtime viewer throws once it closed under a follow. */
const closedViewer = 'The viewer is closed.'

/**
 * `request`'s stream of the read `open` starts, closed with the client; a
 * list resumes the one its token keeps when it may.
 */
export async function streamed(
	live: Live,
	request: Request,
	shape: Shape,
	open: Open,
	list?: Listed,
): Promise<Response> {
	if (list?.resume !== undefined) {
		const taken = await resumed(live, request, list)
		if (taken !== undefined) return taken
	}
	const viewer = await live.realtime.connect(detached(request))
	// Its client left meanwhile, with no token to resume a kept list by: a 499.
	if (request.signal.aborted) {
		viewer.close()
		throw request.signal.reason
	}
	const stream: Stream = {
		viewer,
		relay: relayOf(),
		keep: list && { token: randomUUID(), first: list.first },
		signature: list?.signature ?? '',
		ended: false,
	}
	const { response, finish } = eventsFor(live, request, stream)
	try {
		stream.handle = await run(async () =>
			follow(stream.relay, viewer, shape, open, list?.write),
		)
	} catch (error) {
		finish()
		viewer.close()
		// Its client left during the first read, closing its viewer: a 499.
		const closed = error instanceof Error && error.message === closedViewer
		if (stream.ended && closed) throw request.signal.reason
		throw error
	}
	if (stream.ended) stream.handle.close()
	return response
}
