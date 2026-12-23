// A database lost during a flush: each of its reads fails at its own time, and
// one that nobody waits for yet must not stop the process.
import type { Adapter } from 'ultimabase'
import { defineApp, defineModel, memory } from 'ultimabase'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Loader } from './loader.ts'

const Team = defineModel({
	name: 'Team',
	fields: (f) => ({ posts: f.many(() => Post, { inverse: 'team' }) }),
})
const Post = defineModel({
	name: 'Post',
	fields: (f) => ({ team: f.one(() => Team) }),
})

let waits: number[] = []
const database = memory()
const lost: Adapter = {
	...database,
	find: async () => {
		const wait = waits.shift() ?? 0
		await new Promise((done) => setTimeout(done, wait))
		throw new Error(`Lost after ${wait} ms.`)
	},
}
const app = defineApp({ database: lost, models: [Team, Post] })

const unhandled: unknown[] = []
const keep = (error: unknown): void => void unhandled.push(error)
let listeners: NodeJS.UnhandledRejectionListener[] = []
beforeEach(async () => {
	unhandled.length = 0
	listeners = process.listeners('unhandledRejection')
	process.removeAllListeners('unhandledRejection')
	process.on('unhandledRejection', keep)
	await app.start()
})
afterEach(async () => {
	await app.stop()
	process.off('unhandledRejection', keep)
	for (const each of listeners) process.on('unhandledRejection', each)
})

/** The failures of `ask` for `a`, then for `a` and `b`, read last. */
async function failures(
	ask: (ids: readonly string[]) => Promise<unknown>,
): Promise<readonly string[]> {
	waits = [1, 20]
	const asked = await Promise.allSettled([ask(['a']), ask(['a', 'b'])])
	await new Promise((done) => setTimeout(done, 40))
	expect(waits).toEqual([])
	return asked.map((each) => String(Reflect.get(each, 'reason')))
}
const first = 'Error: Lost after 1 ms.'

it('fails the rows asked by id, and nothing else', async () => {
	const loader = new Loader()
	const found = await failures(async (ids) => loader.load('Post', ids))
	expect(found).toEqual([first, first])
	expect(unhandled).toEqual([])
})

it('fails the rows that hold a key, and nothing else', async () => {
	const loader = new Loader()
	const found = await failures(async (ids) =>
		loader.holding('Post', 'team', ids),
	)
	expect(found).toEqual([first, first])
	expect(unhandled).toEqual([])
})
