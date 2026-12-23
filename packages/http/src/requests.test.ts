// What a route reads and how it refuses (D-108): `validate`, a body that is
// not the JSON or the form it claims, a client that leaves, Hono's
// `HTTPException`, routes tested alone, the development
// log, the server's url, and what Hono offers beyond JSON: streams, forms
// with files, HEAD and preflight requests.
import { connect } from 'node:net'
import { hc } from 'hono/client'
import { HTTPException } from 'hono/http-exception'
import { streamSSE } from 'hono/streaming'
import type { Logger, PluginTypes } from 'ultimabase'
import { defineApp, definePlugin, memory } from 'ultimabase'
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { z } from 'zod'
import type { HttpApi, Routes, StandardSchema } from './index.ts'
import { httpPlugin, routes, validate } from './index.ts'

type Line = { readonly level: string; readonly first: unknown }
function recorder(lines: Line[]): Logger {
	const log = (level: string) => (first: string | object) => {
		lines.push({ level, first })
	}
	const logger: Logger = {
		info: log('info'),
		warn: log('warn'),
		error: log('error'),
		child: () => logger,
	}
	return logger
}

const environment = process.env['NODE_ENV']
let stop: (() => Promise<void>) | undefined
afterEach(async () => {
	await stop?.()
	stop = undefined
	process.env['NODE_ENV'] = environment
})

interface Http extends PluginTypes {
	readonly name: 'http'
	readonly api: HttpApi
}
interface Mounting extends PluginTypes {
	readonly name: 'mounting'
	readonly requires: Http
}
let http: HttpApi | undefined
const mounting = definePlugin<Mounting>({
	name: 'mounting',
	manifest: {
		name: 'mounting',
		version: '1.0.0',
		peerDependencies: { ultimabase: '*' },
	},
	requires: { http: httpPlugin },
	api: ({ plugins }) => {
		http = plugins.http
		plugins.http.mount(
			routes().get('/mounted', (c) => c.text(c.res.headers.get('x-app') ?? '')),
		)
	},
})

/** A started application serving `served`, and what it logged. */
async function serving(...served: Routes[]) {
	const lines: Line[] = []
	const app = defineApp({
		database: memory(),
		plugins: [
			httpPlugin({ port: 0, routes: served, drain: 0 }),
			mounting.plugin(),
		],
		models: [],
		logger: recorder(lines),
	})
	await app.start()
	stop = async () => app.stop()
	const url = http?.url() ?? ''
	return { app, lines, url }
}

const post = async (url: string, body: string) =>
	fetch(url, {
		method: 'POST',
		body,
		headers: { 'content-type': 'application/json' },
	})

const items = routes()
	.post('/items', validate('json', z.object({ name: z.string() })), (c) =>
		c.json({ named: c.req.valid('json').name }, 201),
	)
	.get('/search', validate('query', z.object({ q: z.string().min(2) })), (c) =>
		c.json({ q: c.req.valid('query').q }),
	)

describe('validate', () => {
	it('gives the route the value the schema accepts, typed', async () => {
		const { url } = await serving(items)
		const created = await post(`${url}/items`, '{"name":"lamp"}')
		expect(created.status).toBe(201)
		expect(await created.json()).toStrictEqual({ named: 'lamp' })
		const found = await fetch(`${url}/search?q=la`)
		expect(await found.json()).toStrictEqual({ q: 'la' })
		const client = hc<typeof items>(url)
		const sent = await client.items.$post({ json: { name: 'desk' } })
		const read = await sent.json()
		expectTypeOf(read).toEqualTypeOf<{ named: string }>()
		expect(read).toStrictEqual({ named: 'desk' })
	})

	it('refuses what the schema refuses, as the kernel does', async () => {
		const { url, lines } = await serving(items)
		const wrong = await post(`${url}/items`, '{"name":1}')
		expect(wrong.status).toBe(400)
		expect(await wrong.json()).toStrictEqual({
			code: 'VALIDATION_FAILED',
			message: 'Invalid data.',
			details: {
				issues: [
					{
						path: ['name'],
						message: 'Invalid input: expected string, received number',
					},
				],
			},
		})
		const short = await fetch(`${url}/search?q=l`)
		expect(await short.json()).toMatchObject({
			details: { issues: [{ path: ['q'] }] },
		})
		expect(lines.filter((line) => line.level === 'error')).toStrictEqual([])
	})

	it('refuses a JSON body sent without its content type', async () => {
		const { url } = await serving(items)
		for (const headers of [{ 'content-type': 'text/plain' }, {}]) {
			const plain = await fetch(`${url}/items`, {
				method: 'POST',
				body: '{"name":"desk"}',
				headers,
			})
			expect(plain.status).toBe(415)
			expect(await plain.json()).toStrictEqual({
				code: 'UNSUPPORTED_MEDIA_TYPE',
				message: 'The body is not JSON: send content-type: application/json.',
			})
		}
		const charset = await fetch(`${url}/items`, {
			method: 'POST',
			body: '{"name":"desk"}',
			headers: {
				'content-type': 'application/merge-patch+json; charset=utf-8',
			},
		})
		expect(await charset.json()).toStrictEqual({ named: 'desk' })
	})

	it('keeps the bytes received, read before or after the schema', async () => {
		// A signature covers the bytes sent, their spaces and key order.
		const read: string[] = []
		const raw = routes().post(
			'/raw',
			async (c, next) => {
				read.push(await c.req.text())
				await next()
			},
			validate('json', z.object({ name: z.string() })),
			async (c) => {
				read.push(await c.req.text())
				return c.json({ named: c.req.valid('json').name })
			},
		)
		const { url } = await serving(raw)
		const sent = '{ "z": 1,\n  "name" :"lamp" }'
		const answer = await post(`${url}/raw`, sent)
		expect(await answer.json()).toStrictEqual({ named: 'lamp' })
		expect(read).toStrictEqual([sent, sent])
	})

	it('reads any Standard Schema, its path segments and its absent path', async () => {
		const symbol = Symbol('tag')
		const schema: StandardSchema = {
			'~standard': {
				validate: async () => ({
					issues: [
						{ message: 'Deep.', path: [{ key: 'a' }, 0, symbol] },
						{ message: 'Whole.' },
					],
				}),
			},
		}
		const loose = routes().post('/loose', validate('json', schema), (c) =>
			c.json(c.req.valid('json')),
		)
		const { url } = await serving(loose)
		const refused = await post(`${url}/loose`, '{}')
		expect(await refused.json()).toMatchObject({
			details: {
				issues: [
					{ path: ['a', 0, 'Symbol(tag)'], message: 'Deep.' },
					{ path: [], message: 'Whole.' },
				],
			},
		})
	})
})

describe('a body that is not JSON', () => {
	const raw = routes()
		.post('/raw', async (c) => c.json(await c.req.json()))
		.post('/twice', async (c) => {
			await c.req.raw.text()
			return c.json(await c.req.json())
		})

	it('is the client’s error, read by a route or by validate', async () => {
		const { url, lines } = await serving(raw, items)
		for (const path of ['/raw', '/items']) {
			const malformed = await post(`${url}${path}`, '{oops')
			expect(malformed.status).toBe(400)
			expect(await malformed.json()).toStrictEqual({
				code: 'BAD_REQUEST',
				message: 'Malformed JSON in request body',
			})
		}
		expect(lines.filter((line) => line.level === 'error')).toStrictEqual([])
		const fine = await post(`${url}/raw`, '{"a":1}')
		expect(await fine.json()).toStrictEqual({ a: 1 })
	})

	it('keeps any other failure to read the body the server’s', async () => {
		const { url } = await serving(raw)
		const unusable = await post(`${url}/twice`, '{}')
		expect(unusable.status).toBe(500)
	})
})

describe('a body that is not the form it claims', () => {
	it('is the client’s error, parsed or read as form data', async () => {
		const forms = routes()
			.post('/parsed', async (c) => c.json(await c.req.parseBody()))
			.post('/read', async (c) => c.json([...(await c.req.formData()).keys()]))
		const { url, lines } = await serving(forms)
		for (const path of ['/parsed', '/read']) {
			const malformed = await fetch(`${url}${path}`, {
				method: 'POST',
				body: 'not a form',
				headers: { 'content-type': 'multipart/form-data; boundary=x' },
			})
			expect(malformed.status).toBe(400)
			expect(await malformed.json()).toStrictEqual({
				code: 'BAD_REQUEST',
				message: 'Malformed form data in request body',
			})
		}
		expect(lines.filter((line) => line.level === 'error')).toStrictEqual([])
	})
})

/** Settles once the client left. */
const left = async (signal: AbortSignal) =>
	new Promise((done) => signal.addEventListener('abort', done))

describe('a client that leaves before its body ends', () => {
	it('is no server error: 499 in the log, as nginx', async () => {
		const { url, lines } = await serving(
			routes().post('/raw', async (c) => c.json(await c.req.json())),
		)
		const socket = connect(Number(new URL(url).port), 'localhost', () => {
			socket.write(
				'POST /raw HTTP/1.1\r\nHost: localhost\r\n' +
					'Content-Type: application/json\r\nContent-Length: 100\r\n\r\n{"a":',
			)
			setTimeout(() => socket.destroy(), 20)
		})
		await vi.waitFor(() => {
			const logged = lines.map((line) => String(line.first))
			expect(logged).toContainEqual(expect.stringMatching(/^POST \/raw 499 /))
		})
		expect(lines.filter((line) => line.level === 'error')).toStrictEqual([])
	})

	it('leaves the server’s own failure meanwhile logged', async () => {
		const { url, lines } = await serving(
			routes()
				.get('/bug', async (c) => {
					await left(c.req.raw.signal)
					throw new TypeError('a bug in the route')
				})
				// As a service the route calls, cutting its connection.
				.get('/reset', async (c) => {
					await left(c.req.raw.signal)
					const reset = { code: 'ECONNRESET', syscall: 'read' }
					throw Object.assign(new Error('read ECONNRESET'), reset)
				})
				// As a `fetch` given the request's signal throws.
				.get('/forwarded', async (c) => {
					await left(c.req.raw.signal)
					throw c.req.raw.signal.reason
				}),
		)
		for (const path of ['/bug', '/reset', '/forwarded']) {
			const socket = connect(Number(new URL(url).port), 'localhost', () => {
				socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\n\r\n`)
				setTimeout(() => socket.destroy(), 20)
			})
		}
		await vi.waitFor(() => {
			const logged = lines.map((line) => String(line.first))
			expect(logged).toContainEqual(expect.stringMatching(/^GET \/bug 500 /))
			expect(logged).toContainEqual(expect.stringMatching(/^GET \/reset 500 /))
			expect(logged).toContainEqual(
				expect.stringMatching(/^GET \/forwarded 499 /),
			)
		})
		expect(lines.filter((line) => line.level === 'error')).toHaveLength(2)
	})

	it('logs a reset of the server’s own while the client waits', async () => {
		const { url, lines } = await serving(
			routes().get('/reset', () => {
				throw Object.assign(new Error('aborted'), { code: 'ECONNRESET' })
			}),
		)
		expect((await fetch(`${url}/reset`)).status).toBe(500)
		expect(lines.filter((line) => line.level === 'error')).toHaveLength(1)
	})
})

describe('an HTTPException', () => {
	const refusing = routes()
		.get('/expired', () => {
			throw new HTTPException(401, { message: 'Token expired.' })
		})
		.get('/bare', () => {
			throw new HTTPException(429)
		})
		.get('/nameless', () => {
			throw new HTTPException(306)
		})
		.get('/own', () => {
			throw new HTTPException(402, { res: new Response('Pay first.') })
		})

	it('keeps its status, its message and its response', async () => {
		const { url, lines } = await serving(refusing)
		const expired = await fetch(`${url}/expired`)
		expect(expired.status).toBe(401)
		expect(await expired.json()).toStrictEqual({
			code: 'UNAUTHORIZED',
			message: 'Token expired.',
		})
		expect(await (await fetch(`${url}/bare`)).json()).toStrictEqual({
			code: 'TOO_MANY_REQUESTS',
			message: 'Too Many Requests',
		})
		expect(await (await fetch(`${url}/nameless`)).json()).toStrictEqual({
			code: 'HTTP_306',
			message: 'HTTP_306',
		})
		const own = await fetch(`${url}/own`)
		expect(own.status).toBe(402)
		expect(await own.text()).toBe('Pay first.')
		expect(lines.filter((line) => line.level === 'error')).toStrictEqual([])
	})
})

describe('routes alone', () => {
	it('hold the anonymous caller, and refuse a body that is not JSON', async () => {
		const alone = routes()
			.get('/who', (c) => c.json(c.var.caller))
			.post('/raw', async (c) => c.json(await c.req.json()))
		expect(await (await alone.request('/who')).json()).toStrictEqual({
			kind: 'anonymous',
		})
		const malformed = await alone.request('/raw', {
			method: 'POST',
			body: '{oops',
		})
		expect(malformed.status).toBe(400)
	})

	it('serve a route or an error handler added after a request', async () => {
		const alone = routes().get('/a', (c) => c.text('a'))
		expect(await (await alone.request('/a')).text()).toBe('a')
		alone.get('/b', () => {
			throw new Error('b failed')
		})
		expect((await alone.request('/b')).status).toBe(500)
		alone.onError((error, c) => c.text(error.message, 418))
		const failed = await alone.request('/b')
		expect([failed.status, await failed.text()]).toStrictEqual([
			418,
			'b failed',
		])
	})
})

describe('c.var.logger', () => {
	it('is the application’s logger, named app (D-364)', async () => {
		const lines: { bindings: object; first: unknown; message: unknown }[] = []
		const binding = (bindings: object): Logger => ({
			info: () => undefined,
			warn: (first: unknown, message?: string) => {
				lines.push({ bindings, first, message })
			},
			error: () => undefined,
			child: (more) => binding({ ...bindings, ...more }),
		})
		const hooked = routes().post('/webhooks/payment', (c) => {
			c.var.logger.warn({ event: 'evt_1' }, 'Event of the other mode dropped.')
			return c.body(null, 200)
		})
		const app = defineApp({
			database: memory(),
			plugins: [
				httpPlugin({ port: 0, routes: [hooked], drain: 0 }),
				mounting.plugin(),
			],
			models: [],
			logger: binding({}),
		})
		await app.start()
		stop = async () => app.stop()
		const url = http?.url() ?? ''
		expect((await post(`${url}/webhooks/payment`, '{}')).status).toBe(200)
		expect(lines).toContainEqual({
			bindings: { name: 'app' },
			first: { event: 'evt_1' },
			message: 'Event of the other mode dropped.',
		})
	})
})

describe('a middleware of the application', () => {
	it('runs for the routes after it, other plugins’ included', async () => {
		const own = routes()
			.use(async (c, next) => {
				await next()
				c.header('x-app', 'seen')
			})
			.use('/admin/*', async (c, next) => {
				await next()
				c.header('x-admin', 'seen')
			})
			.get('/admin/panel', (c) => c.text('panel'))
		const { url } = await serving(own)
		const mounted = await fetch(`${url}/mounted`)
		expect(mounted.headers.get('x-app')).toBe('seen')
		expect(mounted.headers.get('x-admin')).toBeNull()
		const panel = await fetch(`${url}/admin/panel`)
		expect(panel.headers.get('x-admin')).toBe('seen')
	})
})

describe('the development log', () => {
	const ping = routes().get('/ping', (c) => c.text('pong'))

	it('logs each request once answered, outside production', async () => {
		const { url, lines } = await serving(ping)
		await fetch(`${url}/ping`)
		await fetch(`${url}/nowhere?x=1`)
		const logged = lines
			.map((line) => String(line.first))
			.filter((line) => /^[A-Z]+ \//.test(line))
		expect(logged).toHaveLength(2)
		expect(logged[0]).toMatch(/^GET \/ping 200 \d+ms$/)
		expect(logged[1]).toMatch(/^GET \/nowhere 404 \d+ms$/)
	})

	it('prints a path’s control characters encoded, matched or not', async () => {
		const { url, lines } = await serving(
			routes().get('/notes/:id', (c) => c.text(c.req.param('id'))),
		)
		const matched = await fetch(`${url}/notes/a%0Ab`)
		expect(await matched.text()).toBe('a\nb')
		await fetch(`${url}/x%0AGET%20/admin%20200%201ms%1B[2K`)
		const logged = lines
			.map((line) => String(line.first))
			.filter((line) => /^[A-Z]+ \//.test(line))
		expect(logged[0]).toMatch(/^GET \/notes\/a%0Ab 200 \d+ms$/)
		expect(logged[1]).toMatch(
			/^GET \/x%0AGET \/admin 200 1ms%1B\[2K 404 \d+ms$/,
		)
	})

	it('logs no request in production', async () => {
		process.env['NODE_ENV'] = 'production'
		const { url, lines } = await serving(ping)
		await fetch(`${url}/ping`)
		const logged = lines.filter((line) => String(line.first).startsWith('GET'))
		expect(logged).toStrictEqual([])
	})
})

describe('url', () => {
	it('is where the server listens, once it started', async () => {
		const { app, url, lines } = await serving()
		expect(url).toMatch(/^http:\/\/localhost:\d+$/)
		expect(lines).toContainEqual({
			level: 'info',
			first: `Listening on ${url}.`,
		})
		await app.stop()
		stop = undefined
		expect(() => http?.url()).toThrow(
			"The HTTP server is not running: read its url from your plugin's start.",
		)
	})
})

describe('beyond JSON', () => {
	it('streams server-sent events, logged once they end', async () => {
		const events = routes().get('/events', (c) =>
			streamSSE(c, async (stream) => {
				await stream.writeSSE({ event: 'tick', data: '1' })
				await stream.writeSSE({ event: 'tick', data: '2' })
			}),
		)
		const { url, lines } = await serving(events)
		const response = await fetch(`${url}/events`)
		expect(response.headers.get('content-type')).toBe('text/event-stream')
		expect(await response.text()).toBe(
			'event: tick\ndata: 1\n\nevent: tick\ndata: 2\n\n',
		)
		const logged = lines.map((line) => String(line.first))
		expect(logged).toContainEqual(expect.stringMatching(/^GET \/events 200 /))
	})

	it('validates a form with a file, under the body limit', async () => {
		const upload = routes().post(
			'/upload',
			validate(
				'form',
				z.object({ title: z.string(), file: z.instanceof(File) }),
			),
			(c) => {
				const { title, file } = c.req.valid('form')
				return c.json({ title, name: file.name, size: file.size })
			},
		)
		const { url } = await serving(upload)
		const form = new FormData()
		form.set('title', 'Report')
		form.set('file', new File(['hello'], 'report.txt'))
		const sent = await fetch(`${url}/upload`, { method: 'POST', body: form })
		expect(await sent.json()).toStrictEqual({
			title: 'Report',
			name: 'report.txt',
			size: 5,
		})
		const missing = new FormData()
		missing.set('title', 'Report')
		const refused = await fetch(`${url}/upload`, {
			method: 'POST',
			body: missing,
		})
		expect(refused.status).toBe(400)
		expect(await refused.json()).toMatchObject({
			code: 'VALIDATION_FAILED',
			details: { issues: [{ path: ['file'] }] },
		})
		const big = new FormData()
		big.set('title', 'Report')
		big.set('file', new File([new Uint8Array(1024 * 1024 + 1)], 'big.bin'))
		const tooLarge = await fetch(`${url}/upload`, { method: 'POST', body: big })
		expect(tooLarge.status).toBe(413)
	})

	it('answers HEAD from a GET route, without its body', async () => {
		const { url } = await serving(routes().get('/page', (c) => c.text('hello')))
		const head = await fetch(`${url}/page`, { method: 'HEAD' })
		expect(head.status).toBe(200)
		expect(await head.text()).toBe('')
	})

	it('ends the stream of a HEAD, which nobody reads', async () => {
		const ended = vi.fn<() => void>()
		const events = routes().get(
			'/events',
			() => new Response(new ReadableStream({ cancel: ended })),
		)
		const { url } = await serving(events)
		await fetch(`${url}/events`, { method: 'HEAD' })
		await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce())
	})

	it.each([
		'application/x-www-form-urlencoded;',
		'application/x-www-form-urlencoded ; charset=utf-8',
		'application/x-www-form-urlencoded, text/plain',
	])('never skips the schema of a form sent as "%s"', async (type) => {
		const role = z.object({ role: z.literal('reader').optional() })
		const { url } = await serving(
			routes().post('/role', validate('form', role), (c) =>
				c.json(c.req.valid('form')),
			),
		)
		const answer = await fetch(`${url}/role`, {
			method: 'POST',
			body: 'role=admin',
			headers: { 'content-type': type },
		})
		expect(answer.status).toBe(400)
	})

	it('answers a preflight for a route another plugin mounted', async () => {
		const { url } = await serving()
		const preflight = await fetch(`${url}/mounted`, {
			method: 'OPTIONS',
			headers: {
				origin: 'http://localhost:5173',
				'access-control-request-method': 'POST',
				'access-control-request-headers': 'x-ultimabase-master-key',
			},
		})
		expect(preflight.status).toBe(204)
		expect(preflight.headers.get('access-control-allow-origin')).toBe(
			'http://localhost:5173',
		)
		expect(preflight.headers.get('access-control-allow-headers')).toBe(
			'x-ultimabase-master-key',
		)
	})
})
