// What changes while a live read opens (D-154): a right lost while its caller
// is read, its plan is made or its function runs, a write its first run
// missed, a connection closed meanwhile.
import { asUser } from '@ultimabase/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { Caller, Feed, Logger, PluginTypes } from 'ultimabase'
import {
	allow,
	defineApp,
	defineFunction,
	defineModel,
	definePlugin,
	master,
	memory,
} from 'ultimabase'
import type { LiveMessage, Realtime, RealtimeApi, Viewer } from './index.ts'
import { realtime, realtimePlugin } from './index.ts'

const M = { as: master }

/** Whether the caller's user is an admin. */
const Right = defineModel({
	name: 'Right',
	fields: (f) => ({ admin: f.boolean() }),
})
const isAdmin = (caller: Caller): boolean =>
	caller.kind === 'user' && Reflect.get(caller.user, 'admin') === true

/** What the step under test waits for: `reached` once it does. */
type Hold = { readonly gate: Promise<void>; readonly reached: () => void }
let holds: { [step: string]: Hold | undefined } = {}
/** Releases what a failed test still holds, for the application to stop. */
let releases: (() => void)[] = []
const pass = async (step: string): Promise<void> => {
	const hold = holds[step]
	holds[step] = undefined
	hold?.reached()
	await hold?.gate
}
/** Holds the next `step`; `held` resolves once it is reached. */
const holding = (step: string) => {
	const gate = Promise.withResolvers<void>()
	const reached = Promise.withResolvers<void>()
	holds[step] = { gate: gate.promise, reached: reached.resolve }
	releases.push(gate.resolve)
	return { held: reached.promise, release: gate.resolve }
}

/** An admin reads each document; the others, the public one. */
const Doc = defineModel({
	name: 'Doc',
	use: [realtime()],
	fields: (f) => ({ title: f.string() }),
}).with({
	access: { read: () => true },
	hooks: {
		beforeFind: async ({ caller, where }) => {
			if (caller.kind === 'master') return undefined
			await pass('plan')
			return isAdmin(caller) ? undefined : where({ title: 'public' })
		},
	},
})
const titles = defineFunction({
	name: 'titles',
	query: true,
	use: [realtime()],
	output: z.array(z.string()),
	run: async ({ caller }) => {
		const found = isAdmin(caller)
			? await Doc.findMany({ orderBy: { title: 'asc' } }, M)
			: []
		await pass('run')
		return found.map(({ title }) => title)
	},
}).with({ access: allow.public, realtime: { debounce: 1 } })

const errors: unknown[] = []
const logger: Logger = {
	info: () => undefined,
	warn: () => undefined,
	error: (first: string | object, message?: string) => {
		errors.push(message ?? first)
	},
	child: () => logger,
}

interface Watching extends PluginTypes {
	readonly name: 'watching'
	readonly requires: Realtime
}
let api: RealtimeApi | undefined
const watching = definePlugin<Watching>({
	name: 'watching',
	manifest: {
		name: 'watching',
		version: '1.0.0',
		peerDependencies: { ultimabase: '*' },
	},
	requires: { realtime: realtimePlugin },
	api: ({ plugins }) => {
		api = plugins.realtime
	},
	identify: async () => {
		const right = await Right.findFirst({}, M)
		await pass('identify')
		const user = { id: 'ada', admin: right?.admin === true }
		return asUser(user)
	},
})

const connect = async (): Promise<Viewer> => {
	if (api === undefined) throw new Error('No realtime API.')
	return api.connect(new Request('http://localhost/'))
}
const listed = async (viewer: Viewer, seen: LiveMessage[]) =>
	viewer.list('Doc', { first: 5, select: { title: true } }, (message) =>
		seen.push(message),
	)
const valued = async (viewer: Viewer, seen: LiveMessage[]) =>
	viewer.value(
		'titles',
		async (caller) => titles.run({ as: caller }),
		(message) => seen.push(message),
	)
const revoke = async () => Right.updateMany({ data: { admin: false } }, M)
const demoted = async (viewer: Viewer) =>
	vi.waitFor(() => expect(isAdmin(viewer.caller)).toBe(false))
/** Waits past the engine's gather, so that a write was flushed. */
const quiet = async () => new Promise((done) => setTimeout(done, 150))

let app: ReturnType<typeof defineApp>
let feed: Feed | undefined
/** Once set, the database tells no change, as one cut from its server. */
let deaf = false
beforeEach(async () => {
	holds = {}
	releases = []
	deaf = false
	errors.length = 0
	const database = memory()
	app = defineApp({
		database: {
			...database,
			find: async (read) => {
				if (read.model === 'Doc') await pass('read')
				return database.find(read)
			},
			start: async (schema, log, given) => {
				feed = given
				const heard: Feed | undefined = given && {
					...given,
					changed: (changes) => {
						if (!deaf) given.changed(changes)
					},
				}
				return database.start(schema, log, heard)
			},
		},
		models: [Right, Doc],
		functions: [titles],
		plugins: [realtimePlugin(), watching.plugin()],
		logger,
	})
	await app.start()
	await Right.create({ data: { admin: true } }, M)
	await Doc.create({ data: { title: 'secret' } }, M)
	await quiet()
})
afterEach(async () => {
	for (const release of releases) release()
	await app.stop()
})

describe('a right lost while its caller is read', () => {
	it('is lost for the reads of the connection', async () => {
		const { held, release } = holding('identify')
		const connecting = connect()
		await held
		await revoke()
		await quiet()
		release()
		const viewer = await connecting
		expect(isAdmin(viewer.caller)).toBe(false)
		const seen: LiveMessage[] = []
		await listed(viewer, seen)
		expect(seen).toMatchObject([{ kind: 'reset', rows: [] }])
	})
})

describe('changes missed while a caller is read', () => {
	it('builds the caller again', async () => {
		const { held, release } = holding('identify')
		const connecting = connect()
		await held
		deaf = true
		await revoke()
		feed?.missed()
		release()
		expect(isAdmin((await connecting).caller)).toBe(false)
	})
})

describe('a right lost while a live list is planned', () => {
	it('plans it again as the new caller', async () => {
		const viewer = await connect()
		const { held, release } = holding('plan')
		const seen: LiveMessage[] = []
		const opening = listed(viewer, seen)
		await held
		await revoke()
		await demoted(viewer)
		release()
		await opening
		expect(seen).toMatchObject([{ kind: 'reset', rows: [] }])
	})
})

describe('a connection closed while its list is read', () => {
	it('gets nothing of its first read', async () => {
		const viewer = await connect()
		const { held, release } = holding('read')
		const seen: LiveMessage[] = []
		const opening = listed(viewer, seen)
		await held
		viewer.close()
		release()
		await opening
		expect(seen).toEqual([])
	})

	it('gets nothing of a write', async () => {
		const viewer = await connect()
		const seen: LiveMessage[] = []
		await listed(viewer, seen)
		const { held, release } = holding('read')
		await Doc.create({ data: { title: 'the other' } }, M)
		await held
		viewer.close()
		release()
		await quiet()
		expect(seen).toMatchObject([{ kind: 'reset' }])
	})

	it('builds its caller no more', async () => {
		const start = vi.spyOn(globalThis, 'setInterval')
		const stop = vi.spyOn(globalThis, 'clearInterval')
		const viewer = await connect()
		expect(start).toHaveBeenCalledTimes(1)
		viewer.close()
		expect(stop).toHaveBeenCalledWith(start.mock.results[0]?.value)
		vi.restoreAllMocks()
	})
})

describe('the first run of a live function', () => {
	it('runs again for a write it missed', async () => {
		const viewer = await connect()
		const { held, release } = holding('run')
		const seen: LiveMessage[] = []
		const opening = valued(viewer, seen)
		await held
		await Doc.create({ data: { title: 'the other' } }, M)
		await quiet()
		release()
		await opening
		await vi.waitFor(() =>
			expect(seen).toEqual([
				{ kind: 'value', revision: 1, value: ['secret'] },
				{ kind: 'value', revision: 2, value: ['secret', 'the other'] },
			]),
		)
	})

	it('sends nothing of what a caller who lost the right read', async () => {
		const viewer = await connect()
		const { held, release } = holding('run')
		const seen: LiveMessage[] = []
		const opening = valued(viewer, seen)
		await held
		await revoke()
		await demoted(viewer)
		release()
		await opening
		expect(seen).toEqual([{ kind: 'value', revision: 1, value: [] }])
	})

	it('sends nothing once its connection closed', async () => {
		const viewer = await connect()
		const { held, release } = holding('run')
		const seen: LiveMessage[] = []
		const opening = valued(viewer, seen)
		await held
		viewer.close()
		release()
		await opening
		expect(seen).toEqual([])
	})
})

describe('a client that cannot be told that its read closed', () => {
	it('is logged, and the other connections keep following', async () => {
		const broken = await connect()
		let sent = 0
		await broken.list('Doc', { first: 5 }, () => {
			sent += 1
			if (sent > 1) throw new Error('The socket is gone.')
		})
		const seen: LiveMessage[] = []
		await listed(await connect(), seen)
		await Doc.create({ data: { title: 'one' } }, M)
		await vi.waitFor(() => expect(broken.closed).toBe(true))
		await Doc.create({ data: { title: 'two' } }, M)
		await vi.waitFor(() => expect(seen).toHaveLength(3))
		expect(errors).toEqual([
			'A live read of Doc failed: it reads again.',
			'A live read of Doc failed: it closes.',
			'A live viewer failed.',
			'A close listener failed.',
		])
	})
})
