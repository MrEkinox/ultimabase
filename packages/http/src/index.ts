// `httpPlugin()` and `routes()` (D-106): a Node server for the application's
// Hono routes, each of which reads the caller as `c.var.caller`.
import type { Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { Hono } from 'hono'
import type { Caller, Logger, PluginOf, PluginTypes } from 'ultimabase'
import { definePlugin } from 'ultimabase'
import manifest from '../package.json' with { type: 'json' }
import type { HttpEnv, HttpOptions, Mounted, Routes } from './app.ts'
import { addresses, sourceOf } from './address.ts'
import { allowing, appOf } from './app.ts'
import { limiter } from './limit.ts'
import type { Probes, ReadyCheck } from './probes.ts'
import { startingGate } from './probes.ts'
import { hold } from './request.ts'
import { warnUntyped } from './transport.ts'
import {
	closeStreams,
	drainOf,
	listening,
	portOf,
	serverOf,
	shutdown,
} from './server.ts'
import type { Accept, Close, Closing, Gate, Taker } from './upgrade.ts'
import { closeUpgrades, upgrading } from './upgrade.ts'

export type { HttpEnv, HttpOptions, Routes } from './app.ts'
export type { RateLimit } from './limit.ts'
export type { ReadyCheck } from './probes.ts'
export type { Accept, Close, Closing, Gate, Upgrade } from './upgrade.ts'
export { clientOf } from './client.ts'
export type { StandardSchema } from './validate.ts'
export { validate } from './validate.ts'

/** What the HTTP plugin offers other plugins (D-107). */
export interface HttpApi {
	/**
	 * Adds routes after the application's; call it from your `api`. With
	 * `bodyLimit: false`, they read their own body (D-153).
	 */
	mount(routes: Routes, options?: { readonly bodyLimit?: false }): void
	/**
	 * Takes the WebSocket upgrades of `path`, once their origin is one CORS
	 * allows and the `upgrade` gate let them through; call it from your
	 * `api` (D-154). `close` closes its sockets with a code (D-166).
	 */
	upgrade(
		path: string,
		accept: Accept,
		options?: { readonly close?: Close },
	): void
	/**
	 * Closes the WebSockets open on every path, or on `path`, with `code`:
	 * those of a plugin that gave no `close` are cut (D-166).
	 */
	closeUpgrades(closing: Closing): void
	/**
	 * Ends the open event streams (`text/event-stream` answers): each client
	 * reconnects, as maintenance needs (D-205).
	 */
	closeStreams(): void
	/**
	 * Adds a check `GET /ready` runs on each request: it answers 503 while
	 * one fails; call it from your `api` (D-204).
	 */
	ready(check: ReadyCheck): void
	/**
	 * Answers each request, past CORS, before the caller and the routes, and
	 * each WebSocket upgrade, past the application's `upgrade`: a response
	 * refuses it; call it from your `api` (D-205).
	 */
	gate(gate: Gate): void
	/** Where the server listens, `http://localhost:3000`, once it started. */
	url(): string
}

/** The HTTP plugin's types (D-57). */
export interface Http extends PluginTypes {
	readonly name: 'http'
	readonly appOptions: HttpOptions
	readonly api: HttpApi
	readonly errors:
		| 'BAD_REQUEST'
		| 'BAD_USER_INPUT'
		| 'PAYLOAD_TOO_LARGE'
		| 'UNSUPPORTED_MEDIA_TYPE'
}

// Each running application's server and mounted routes, by the context its
// plugin received.
const servers = new WeakMap<object, Server>()
const mounts = new WeakMap<object, Mounted[]>()
const upgrades = new WeakMap<object, Map<string, Taker>>()
const taken = new WeakMap<object, ReadonlyMap<Duplex, string>>()
const urls = new WeakMap<object, string>()
const probing = new WeakMap<object, Probes & { drain: number }>()
const gated = new WeakMap<object, Gate[]>()
const closings = new WeakMap<object, ReturnType<typeof shutdown>>()

/** The server's close, begun once; none before it listens. */
function closingOf(context: { readonly logger: Logger }) {
	const server = servers.get(context)
	if (server === undefined) return undefined
	const begun =
		closings.get(context) ??
		shutdown(server, context.logger, taken.get(context) ?? new Map())
	closings.set(context, begun)
	return begun
}

const http = definePlugin<Http>({
	name: 'http',
	manifest,
	api: (context) => {
		const mounted: Mounted[] = []
		const takers = new Map<string, Taker>()
		const gates: Gate[] = []
		const probes = {
			started: false,
			stopping: false,
			checks: new Array<ReadyCheck>(),
			drain: 0,
		}
		warnUntyped(context.models, context.logger)
		mounts.set(context, mounted)
		upgrades.set(context, takers)
		probing.set(context, probes)
		gated.set(context, gates)
		const building = (what: string) => {
			if (mounts.has(context)) return
			throw new Error(
				`The HTTP server is running: ${what} from your plugin's api.`,
			)
		}
		return {
			mount: (routes, mountOptions) => {
				building('mount routes')
				mounted.push({ routes, bodyLimit: mountOptions?.bodyLimit ?? true })
			},
			upgrade: (path, accept, upgradeOptions) => {
				building('take upgrades')
				if (takers.has(path)) {
					throw new Error(`Two plugins take the upgrades of ${path}.`)
				}
				takers.set(path, { accept, close: upgradeOptions?.close })
			},
			ready: (check) => {
				building('add readiness checks')
				probes.checks.push(check)
			},
			gate: (gate) => {
				building('add gates')
				gates.push(gate)
			},
			closeUpgrades: (closing) => {
				closeUpgrades(takers, taken.get(context), closing)
			},
			closeStreams: () => {
				const server = servers.get(context)
				if (server !== undefined) closeStreams(server)
			},
			url: () => {
				const url = urls.get(context)
				if (url === undefined) {
					throw new Error(
						"The HTTP server is not running: read its url from your plugin's start.",
					)
				}
				return url
			},
		}
	},
	start: async (context) => {
		const { options, identify, logger } = context
		const port = portOf(options.port)
		const probes = probesOf(context)
		probes.drain = drainOf(options.drain)
		const mounted = mounts.get(context) ?? []
		const starting = startingGate(probes)
		const gates = gated.get(context) ?? []
		const rateLimit = limiter(options.rateLimit, identify, logger)
		const addressOf = addresses(sourceOf(options), logger)
		const app = appOf(
			options,
			mounted,
			{ probes, gates: [starting, ...gates], rateLimit, addressOf },
			identify,
			logger,
		)
		mounts.delete(context)
		const server = serverOf(app.fetch)
		const takers = upgrades.get(context) ?? new Map<string, Taker>()
		taken.set(
			context,
			upgrading(server, {
				takers,
				gates: [
					starting,
					...(options.upgrade === undefined ? [] : [options.upgrade]),
					...gates,
				],
				rateLimit,
				allows: allowing(options),
				addressOf,
				logger,
			}),
		)
		const bound = await listening(server, port)
		servers.set(context, server)
		const url = `http://localhost:${bound}`
		urls.set(context, url)
		logger.info(`Listening on ${url}.`)
	},
	started: (context) => {
		probesOf(context).started = true
	},
	// `/ready` answers 503, and the load balancer has `drain` to leave (D-204).
	// Then answers the running requests before any plugin stops (D-395).
	stopping: async (context) => {
		const probes = probesOf(context)
		probes.stopping = true
		if (probes.drain > 0) {
			await new Promise((resolve) => setTimeout(resolve, probes.drain))
		}
		await closingOf(context)?.answered
	},
	// Then waits for the streams and sockets the plugins' stop ended (D-59, D-106).
	stop: async (context) => {
		const closed = closingOf(context)?.closed
		for (const map of [servers, urls, probing, gated, taken, closings]) {
			map.delete(context)
		}
		await closed
	},
})

/** The probes' state of the context `api` received. */
function probesOf(context: object): Probes & { drain: number } {
	const probes = probing.get(context)
	if (probes === undefined) throw new Error('The HTTP plugin has no api.')
	return probes
}

/** The application's HTTP server (D-66, D-106). */
export const httpPlugin: PluginOf<Http> = http.plugin

const anonymous: Caller = { kind: 'anonymous' }

/**
 * Routes whose context holds the request's caller, `c.var.caller`: the
 * anonymous one when no application read it, as in `routes().request(…)`.
 */
export const routes = (): Routes => {
	const own = new Hono<HttpEnv>()
	// Mounted, they read the server's caller: a middleware of their own would
	// run on each request the server answers, and be one more span (D-451).
	// Alone, the anonymous caller is held before them, by an application
	// built again only when a route or the error handler changed: `route`
	// copies them when it mounts.
	let alone: Hono<HttpEnv> | undefined
	let count = 0
	const onError = own.onError
	own.onError = (handler) => {
		alone = undefined
		return onError(handler)
	}
	own.fetch = (request, env, context) => {
		if (alone === undefined || count !== own.routes.length) {
			count = own.routes.length
			alone = new Hono<HttpEnv>()
				.use(async (c, next) => {
					hold(c, anonymous, '')
					await next()
				})
				.route('/', own)
		}
		return alone.fetch(request, env, context)
	}
	return own
}
