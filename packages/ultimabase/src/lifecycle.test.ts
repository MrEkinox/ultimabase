// `start` and `stop` (D-59, D-91): the plugins' `start` and `stop`, the
// loggers that name their source, the operations `stop` waits for, and
// `SIGTERM`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Adapter } from './adapter.ts'
import type { Logger, PluginTypes } from './index.ts'
import {
	defineApp,
	defineModel,
	definePlugin,
	master,
	memory,
	transaction,
} from './index.ts'

const M = { as: master }
const anId: unknown = expect.any(String)
const manifest = {
	name: 'test-plugin',
	version: '1.0.0',
	peerDependencies: { ultimabase: '*' },
}
const log: string[] = []
const failing = new Set<string>()

type Entry = {
	readonly level: string
	readonly name?: unknown
	readonly first: unknown
	readonly message: string | undefined
}
const entries: Entry[] = []
function recorder(bindings: object = {}): Logger {
	const at =
		(level: string) =>
		(first: string | object, message?: string): void => {
			entries.push({ level, ...bindings, first, message })
		}
	return {
		info: at('info'),
		warn: at('warn'),
		error: at('error'),
		child: (more) => recorder({ ...bindings, ...more }),
	}
}

let gate: Promise<void> = Promise.resolve()
/** What search's `stopping` waits for. */
let leaving: Promise<void> = Promise.resolve()
const Note = defineModel({
	name: 'Note',
	fields: (f) => ({ text: f.string() }),
}).with({
	hooks: {
		afterCreateCommit: async () => {
			await gate
			log.push('Note.afterCreateCommit')
		},
	},
})

interface Cache extends PluginTypes {
	readonly name: 'cache'
	readonly appOptions: { readonly size: number }
}
const cache = definePlugin<Cache>({
	name: 'cache',
	manifest,
	start: ({ options, logger }) => {
		log.push(`cache.start ${options.size}`)
		logger.info('Warm.')
		if (failing.has('cache.start')) throw new Error('cache.start failed.')
	},
	started: () => {
		log.push('cache.started')
	},
	stopping: () => {
		log.push('cache.stopping')
	},
	stop: () => {
		log.push('cache.stop')
		if (failing.has('cache.stop')) throw new Error('cache.stop failed.')
	},
})

interface Search extends PluginTypes {
	readonly name: 'search'
	readonly requires: Cache
}
const search = definePlugin<Search>({
	name: 'search',
	manifest,
	requires: { cache: cache.plugin },
	// Seeds at start; its stop still reads the database.
	start: async () => {
		await Note.create({ data: { text: 'seed' } }, M)
		log.push('search.start')
		if (failing.has('search.start')) throw new Error('search.start failed.')
	},
	started: () => {
		log.push('search.started')
	},
	stopping: async () => {
		await leaving
		log.push('search.stopping')
		if (failing.has('search.stopping'))
			throw new Error('search.stopping failed.')
	},
	stop: async () => {
		log.push(`search.stop ${await Note.count({}, M)}`)
		if (failing.has('search.stop')) throw new Error('search.stop failed.')
	},
})

const tracked = (): Adapter => {
	const database = memory()
	return {
		...database,
		stop: async () => {
			log.push('database.stop')
			await database.stop()
		},
	}
}
const started = () =>
	defineApp({
		database: tracked(),
		// Out of order: each plugin starts after those it needs.
		plugins: [search.plugin(), cache.plugin({ size: 2 })],
		models: [Note],
		logger: recorder(),
	})
const stopped = { message: 'Note is not a model of a started application.' }
const listeners = () => process.listenerCount('SIGTERM')

let open: () => void = () => undefined
/** Holds every `afterCreateCommit` until `open()`. */
const held = () => {
	gate = new Promise((done) => {
		open = done
	})
}
/** Sends `SIGTERM`, with `process.kill` stubbed. */
const killed = () => {
	const kill = vi.spyOn(process, 'kill').mockImplementation(() => true)
	process.emit('SIGTERM', 'SIGTERM')
	return kill
}

let app: ReturnType<typeof started>
let before: number
beforeEach(() => {
	log.length = 0
	entries.length = 0
	failing.clear()
	gate = Promise.resolve()
	leaving = Promise.resolve()
	before = listeners()
	app = started()
})
afterEach(async () => {
	failing.clear()
	await app.stop()
	vi.restoreAllMocks()
})

describe('plugins', () => {
	it('start after those they need and stop in reverse', async () => {
		await app.start()
		await app.stop()
		expect(log).toEqual([
			'cache.start 2',
			'Note.afterCreateCommit',
			'search.start',
			'cache.started',
			'search.started',
			'cache.stopping',
			'search.stopping',
			'search.stop 1',
			'cache.stop',
			'database.stop',
		])
	})

	it('log under their name, the kernel under ultimabase', async () => {
		await app.start()
		await app.stop()
		expect(entries).toEqual([
			{ level: 'info', name: 'cache', first: 'Warm.', message: undefined },
			{
				level: 'info',
				name: 'ultimabase',
				first: 'Application started.',
				message: undefined,
			},
			{
				level: 'info',
				name: 'ultimabase',
				first: 'Application stopped.',
				message: undefined,
			},
		])
	})

	it('stop those that started when one fails to start', async () => {
		failing.add('search.start')
		await expect(app.start()).rejects.toThrow('search.start failed.')
		expect(log.slice(-2)).toEqual(['cache.stop', 'database.stop'])
		await expect(Note.count({}, M)).rejects.toMatchObject(stopped)
		expect(listeners()).toBe(before)
		failing.clear()
		await app.start()
		expect(await Note.count({}, M)).toBe(1)
	})

	it('all stop when one fails to stop', async () => {
		await app.start()
		failing.add('search.stop')
		await expect(app.stop()).rejects.toThrow('search.stop failed.')
		expect(log.slice(-3)).toEqual([
			'search.stop 1',
			'cache.stop',
			'database.stop',
		])
		expect(entries).toContainEqual({
			level: 'error',
			name: 'search',
			first: {
				correlationId: anId,
				err: new Error('search.stop failed.'),
			},
			message: 'The plugin failed to stop.',
		})
		await expect(Note.count({}, M)).rejects.toMatchObject(stopped)
	})

	it('all leave before any stops, and stop when one fails to', async () => {
		await app.start()
		const { promise, resolve } = Promise.withResolvers<void>()
		leaving = promise
		failing.add('search.stopping')
		const stopping = app.stop()
		await vi.waitFor(() => {
			expect(log.at(-1)).toBe('cache.stopping')
		})
		expect(log).not.toContain('search.stop 1')
		resolve()
		await expect(stopping).rejects.toThrow('search.stopping failed.')
		expect(log.slice(-4)).toEqual([
			'search.stopping',
			'search.stop 1',
			'cache.stop',
			'database.stop',
		])
		expect(entries).toContainEqual({
			level: 'error',
			name: 'search',
			first: {
				correlationId: anId,
				err: new Error('search.stopping failed.'),
			},
			message: 'The plugin failed to stop.',
		})
	})

	it('refuse a start that is not a function', () => {
		const definition = { name: 'odd', manifest, start: 1 }
		expect(() => {
			Reflect.apply(definePlugin, undefined, [definition])
		}).toThrow(new TypeError('odd.start is a function.'))
	})
})

describe('start', () => {
	it('stops its database when another application is running', async () => {
		await app.start()
		const other = started()
		await expect(other.start()).rejects.toThrow('already running')
		expect(log.filter((line) => line === 'database.stop')).toHaveLength(1)
		expect(listeners()).toBe(before + 1)
	})

	it('stops its database once when its tables cannot be read', async () => {
		const unreadable = defineApp({
			database: {
				...tracked(),
				migrations: {
					snapshot: () => ({}),
					plan: () => [],
					stored: async () => {
						throw new Error('Unreadable.')
					},
					apply: async () => undefined,
					reset: async () => [],
				},
			},
			models: [Note],
			logger: recorder(),
		})
		await expect(unreadable.start()).rejects.toThrow('Unreadable.')
		expect(log).toEqual(['database.stop'])
	})

	it('says why it failed, though its database fails to stop too', async () => {
		failing.add('search.start')
		const broken = defineApp({
			database: {
				...memory(),
				stop: async () => {
					throw new Error('Not stopped.')
				},
			},
			models: [Note],
			plugins: [cache.plugin({ size: 1 }), search.plugin()],
			logger: recorder(),
		})
		await expect(broken.start()).rejects.toThrow('search.start failed.')
		expect(entries).toContainEqual(
			expect.objectContaining({
				level: 'error',
				message: 'The database failed to stop.',
			}),
		)
	})

	it('is refused while its database stops', async () => {
		const closing = Promise.withResolvers<void>()
		const closed = Promise.withResolvers<void>()
		const database = memory()
		const slow = defineApp({
			database: {
				...database,
				stop: async () => {
					closing.resolve()
					await closed.promise
					await database.stop()
				},
			},
			models: [Note],
			logger: recorder(),
		})
		await slow.start()
		const stopping = slow.stop()
		await closing.promise
		await expect(slow.start()).rejects.toThrow(
			'The application is stopping: await `stop` first.',
		)
		closed.resolve()
		await stopping
		await slow.start()
		await slow.stop()
	})

	it('refuses a second start while the first runs', async () => {
		const [first, second] = await Promise.allSettled([app.start(), app.start()])
		expect(first.status).toBe('fulfilled')
		expect(second).toMatchObject({
			status: 'rejected',
			reason: new Error('The application is running.'),
		})
		// The refused start left the database of the first one started.
		await expect(Note.count({}, M)).resolves.toBe(1)
	})
})

describe('stop', () => {
	it('waits for running operations and their commit hooks', async () => {
		await app.start()
		held()
		const writing = Note.create({ data: { text: 'late' } }, M)
		const stopping = app.stop()
		await new Promise((done) => setTimeout(done, 5))
		expect(log).not.toContain('database.stop')
		open()
		await Promise.all([writing, stopping])
		expect(log.slice(-2)).toEqual(['Note.afterCreateCommit', 'database.stop'])
	})

	it('waits for a running transaction', async () => {
		await app.start()
		held()
		const writing = transaction(async () =>
			Note.create({ data: { text: 'late' } }, M),
		)
		const stopping = app.stop()
		open()
		await Promise.all([writing, stopping])
		expect(log.slice(-2)).toEqual(['Note.afterCreateCommit', 'database.stop'])
	})

	it('during a start, stops the application once it has started (D-497)', async () => {
		const starting = app.start()
		await Promise.all([app.stop(), app.stop()])
		await starting
		expect(log.filter((line) => line === 'database.stop')).toHaveLength(1)
		await expect(Note.count({}, M)).rejects.toThrow(stopped.message)
		expect(listeners()).toBe(0)
	})

	it('during a start that fails, leaves the error to the start', async () => {
		failing.add('search.start')
		const starting = app.start()
		await Promise.all([
			expect(starting).rejects.toThrow('search.start failed.'),
			expect(app.stop()).resolves.toBeUndefined(),
		])
		expect(log.filter((line) => line === 'database.stop')).toHaveLength(1)
	})

	it('runs once when called twice, and not before start', async () => {
		await app.stop()
		await app.start()
		await Promise.all([app.stop(), app.stop()])
		expect(log.filter((line) => line === 'database.stop')).toHaveLength(1)
		await expect(app.start()).resolves.toBeUndefined()
		await expect(app.start()).rejects.toThrow('The application is running.')
	})
})

describe('SIGTERM', () => {
	it('stops the application, then ends the process', async () => {
		await app.start()
		expect(listeners()).toBe(before + 1)
		const kill = killed()
		await vi.waitFor(() => {
			expect(kill).toHaveBeenCalledWith(process.pid, 'SIGTERM')
		})
		expect(log.slice(-1)).toEqual(['database.stop'])
		expect(listeners()).toBe(before)
	})

	it('ends the process once its output is written', async () => {
		await app.start()
		// Writes to a pipe complete later on macOS: the last lines would be lost.
		const pending: (() => void)[] = []
		const streams = [process.stdout, process.stderr].map((stream) =>
			vi.spyOn(stream, 'write').mockImplementation((...args: unknown[]) => {
				const done = args.at(-1)
				if (typeof done === 'function') {
					pending.push(() => {
						Reflect.apply(done, undefined, [])
					})
				}
				return true
			}),
		)
		const kill = killed()
		await vi.waitFor(() => {
			expect(pending).toHaveLength(2)
		})
		expect(kill).not.toHaveBeenCalled()
		for (const stream of streams) stream.mockRestore()
		for (const write of pending) write()
		await vi.waitFor(() => {
			expect(kill).toHaveBeenCalledWith(process.pid, 'SIGTERM')
		})
	})

	it('ends the process when the stop fails, and logs why', async () => {
		await app.start()
		failing.add('cache.stop')
		const kill = killed()
		await vi.waitFor(() => {
			expect(kill).toHaveBeenCalledWith(process.pid, 'SIGTERM')
		})
		expect(entries).toContainEqual({
			level: 'error',
			name: 'ultimabase',
			first: {
				correlationId: anId,
				err: new Error('cache.stop failed.'),
			},
			message: 'The application stopped with an error.',
		})
	})

	it('is no longer listened to once stopped', async () => {
		await app.start()
		await app.stop()
		expect(listeners()).toBe(before)
	})
})
