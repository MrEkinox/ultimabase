// A browser on the example's front end, for the tests against Firebase: the
// page and the service worker of `src`, built for the project under test,
// on the origin that also answers the application's API.
import { mkdtemp } from 'node:fs/promises'
import type { IncomingMessage, Server } from 'node:http'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { chromium } from 'playwright'
import { build } from 'vite'

/** What `src/firebase.ts` holds, of the project under test. */
export type Project = {
	readonly config: Readonly<Record<string, string>>
	readonly vapidKey: string
}

/** One script of `src`, built for a browser; its exports go on `name`. */
async function script(
	file: string,
	name: string,
	project: Project,
): Promise<string> {
	const entry = join(import.meta.dirname, '..', file)
	const built = await build({
		configFile: false,
		logLevel: 'warn',
		plugins: [
			{
				name: 'project',
				load: (id) =>
					id.endsWith('/src/firebase.ts')
						? `export const config = ${JSON.stringify(project.config)}
							export const vapidKey = ${JSON.stringify(project.vapidKey)}`
						: undefined,
			},
		],
		build: { write: false, lib: { entry, name, formats: ['iife'] } },
	})
	const [output] = Array.isArray(built) ? built : [built]
	if (output === undefined || !('output' in output)) {
		throw new Error(`Vite built nothing of ${file}.`)
	}
	return output.output[0].code
}

/** Serves the front end, and passes `/api` on to the application. */
async function served(project: Project, api: () => string): Promise<Server> {
	const files = new Map([
		['/', ['text/html', '<!doctype html><script src="/page.js"></script>']],
		[
			'/page.js',
			['text/javascript', await script('notifications.ts', 'front', project)],
		],
		['/sw.js', ['text/javascript', await script('sw.ts', 'worker', project)]],
	])
	const answer = async (incoming: IncomingMessage): Promise<Response> => {
		const path = incoming.url ?? '/'
		const [type, body] = files.get(path) ?? []
		if (type !== undefined) {
			return new Response(body, { headers: { 'content-type': type } })
		}
		if (!path.startsWith('/api/')) return new Response('', { status: 404 })
		return fetch(`${api()}${path}`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				authorization: incoming.headers.authorization ?? '',
			},
			body: await text(incoming),
		})
	}
	const server = createServer((incoming, outgoing) => {
		void (async () => {
			const response = await answer(incoming)
			const type = response.headers.get('content-type') ?? ''
			outgoing.writeHead(response.status, { 'content-type': type })
			outgoing.end(await response.text())
		})()
	})
	await new Promise<void>((resolve) => {
		server.listen(0, 'localhost', resolve)
	})
	return server
}

/** Opens the front end in a new browser, which allows its notifications. */
export async function opened(project: Project, api: () => string) {
	const server = await served(project, api)
	const address = server.address()
	if (address === null || typeof address === 'string') {
		throw new Error('The front end listens on no port.')
	}
	const origin = `http://localhost:${address.port}`
	// A profile of its own on disk: a private window receives no push. The
	// `chromium` channel is the whole browser, headless.
	const context = await chromium.launchPersistentContext(
		await mkdtemp(join(tmpdir(), 'ultimabase-fcm-')),
		{ channel: 'chromium', headless: true },
	)
	await context.grantPermissions(['notifications'], { origin })
	const page = await context.newPage()
	return {
		page,
		/** Loads the page anew. */
		load: async () => {
			await page.goto(origin)
		},
		/** The notifications on screen, as the service worker showed them. */
		shown: async () =>
			page.evaluate(async () => {
				const worker = await navigator.serviceWorker.ready
				const all = await worker.getNotifications()
				return all.map(({ title, body, tag, data }) => {
					const url: unknown = data
					return { title, body, tag, url }
				})
			}),
		close: async () => {
			await context.close()
			server.close()
		},
	}
}
