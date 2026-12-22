// A transaction ends once its queries settle (D-208): its ROLLBACK or COMMIT
// never runs beside a query still in it, as a database connection runs one
// statement at a time.
import { setTimeout } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Adapter, Logger } from './index.ts'
import {
	Conflict,
	defineApp,
	defineModel,
	master,
	memory,
	PublicError,
	transaction,
} from './index.ts'

const M = { as: master }

const Account = defineModel({
	name: 'Account',
	fields: (f) => ({ name: f.string() }),
})

const silent: Logger = {
	info: () => undefined,
	warn: () => undefined,
	error: () => undefined,
	child: () => silent,
}

/** What each find in a transaction does, in order; then it reads. */
const plan: ('slow' | 'fail' | 'conflict' | 'lost')[] = []
/** How each transaction ended, and how many of its queries still ran. */
const ends: { end: 'commit' | 'rollback'; busy: number }[] = []

/** `memory()`, its finds in a transaction following `plan`. */
function tracking(): Adapter {
	const base = memory()
	return {
		...base,
		begin: async (options) => {
			const tx = await base.begin(options)
			let busy = 0
			let lost = false
			return {
				...tx,
				find: async (read) => {
					busy += 1
					try {
						const step = plan.shift()
						if (step === 'slow') await setTimeout(20)
						if (step === 'fail') throw new Error('The server went away.')
						if (step === 'conflict') throw new Conflict()
						if (step === 'lost') {
							lost = true
							throw new Error('Connection terminated unexpectedly')
						}
						return await tx.find(read)
					} finally {
						busy -= 1
					}
				},
				commit: async () => {
					ends.push({ end: 'commit', busy })
					await tx.commit()
				},
				rollback: async () => {
					ends.push({ end: 'rollback', busy })
					await tx.rollback()
					// As `pg` refuses a query on a connection the server ended.
					if (lost) throw new Error('The client is not queryable.')
				},
			}
		},
	}
}

let app: ReturnType<typeof defineApp>

beforeEach(async () => {
	plan.length = 0
	ends.length = 0
	app = defineApp({ database: tracking(), models: [Account], logger: silent })
	await app.start()
})
afterEach(async () => {
	await app.stop()
})

const read = async () => Account.findMany({}, M)

describe('a transaction (D-208)', () => {
	it('rolls back once the siblings of a failed query settle', async () => {
		plan.push('slow', 'fail')
		await expect(
			transaction(async () => Promise.all([read(), read()])),
		).rejects.toThrow('The server went away.')
		expect(ends).toEqual([{ end: 'rollback', busy: 0 }])
	})

	it('commits once a read the callback did not wait for settles', async () => {
		plan.push('slow')
		const left: Promise<unknown>[] = []
		await transaction(async () => {
			await Account.create({ data: { name: 'ada' } }, M)
			left.push(read())
		})
		expect(ends).toEqual([{ end: 'commit', busy: 0 }])
		expect(await Promise.all(left)).toMatchObject([[{ name: 'ada' }]])
	})

	it('rolls back when a read the callback did not wait for fails', async () => {
		plan.push('fail')
		const left: Promise<unknown>[] = []
		await expect(
			transaction(async () => {
				await Account.create({ data: { name: 'ada' } }, M)
				left.push(read().catch(() => undefined))
			}),
		).rejects.toThrow('The server went away.')
		await Promise.all(left)
		expect(ends).toEqual([{ end: 'rollback', busy: 0 }])
		expect(await Account.count({}, M)).toBe(0)
	})

	it('runs a serializable one again once a conflict’s siblings settle', async () => {
		plan.push('slow', 'conflict')
		const rows = await transaction(async () => Promise.all([read(), read()]), {
			isolation: 'serializable',
		})
		expect(rows).toEqual([[], []])
		expect(ends).toEqual([
			{ end: 'rollback', busy: 0 },
			{ end: 'commit', busy: 0 },
		])
	})
})

describe('a query left running after its write ended (D-477)', () => {
	let late: Promise<unknown>[] = []
	let over = Promise.withResolvers<void>()
	/** Creates an account once the test calls `runLate`. */
	const startLate = (name: string): void => {
		late.push(
			over.promise.then(async () => Account.create({ data: { name } }, M)),
		)
	}
	/** Runs the queries left behind: the write that started them is over. */
	const runLate = async (): Promise<unknown> => {
		const started = late
		over.resolve()
		late = []
		over = Promise.withResolvers()
		return Promise.all(started)
	}
	const Order = defineModel({
		name: 'Order',
		fields: (f) => ({ item: f.string() }),
	}).with({ hooks: { beforeCreate: () => startLate('late') } })

	beforeEach(async () => {
		late = []
		await app.stop()
		app = defineApp({
			database: tracking(),
			models: [Account, Order],
			logger: silent,
		})
		await app.start()
	})

	it('is refused after a write of one statement, and begins nothing', async () => {
		await Order.create({ data: { item: 'pen' } }, M)
		await expect(runLate()).rejects.toThrow('has ended')
		// A transaction nobody ends would hold this one forever.
		await transaction(async () => Account.create({ data: { name: 'a' } }, M))
		expect(ends).toEqual([{ end: 'commit', busy: 0 }])
		expect(await read()).toMatchObject([{ name: 'a' }])
	})

	it('is refused after a transaction, committed or not', async () => {
		await transaction(async () => startLate('late'))
		await expect(runLate()).rejects.toThrow('has ended')
		await transaction(async () => {
			startLate('late')
			throw new Error('Undone.')
		}).catch(() => undefined)
		await expect(runLate()).rejects.toThrow('has ended')
		expect(await read()).toEqual([])
	})

	it('runs when a commit hook starts it', async () => {
		const Sale = defineModel({
			name: 'Sale',
			fields: (f) => ({ item: f.string() }),
		}).with({ hooks: { afterCreateCommit: () => startLate('later') } })
		await app.stop()
		app = defineApp({
			database: tracking(),
			models: [Account, Sale],
			logger: silent,
		})
		await app.start()
		await Sale.create({ data: { item: 'pen' } }, M)
		await runLate()
		expect(await read()).toMatchObject([{ name: 'later' }])
	})
})

describe('a transaction whose connection is lost (D-36)', () => {
	it('rejects with the failure, not with the ROLLBACK it refuses', async () => {
		plan.push('lost')
		await expect(transaction(read)).rejects.toThrow(
			'Connection terminated unexpectedly',
		)
	})

	it('rejects with the error the callback throws', async () => {
		plan.push('lost')
		const refused = new PublicError('ACCESS_DENIED', 'Not yours.')
		await expect(
			transaction(async () => {
				await read().catch(() => undefined)
				throw refused
			}),
		).rejects.toBe(refused)
	})

	it('rejects with a failure the callback caught', async () => {
		plan.push('lost')
		await expect(
			transaction(async () => {
				await read().catch(() => undefined)
			}),
		).rejects.toThrow('Connection terminated unexpectedly')
		expect(ends).toEqual([{ end: 'rollback', busy: 0 }])
	})
})
