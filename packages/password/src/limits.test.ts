// password's limits against many addresses (D-114): IPv6 networks, the
// account and address ceilings, the hashing queue and the hourly limits.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Adapter } from 'ultimabase'
import { memory, PublicError } from 'ultimabase'
import { hashPassword, lanes, threads, waiting } from './hash.ts'
import {
	hourly,
	limited,
	networkOf,
	PasswordAttempt,
	PasswordRequest,
} from './models.ts'
import { graphqlOf, M, signUpQuery, started } from './test/app.ts'

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
	vi.restoreAllMocks()
	await stop?.()
	stop = undefined
})

async function server() {
	const running = await started()
	stop = async () => running.app.stop()
	return running
}

const wrong = async () => {
	throw new PublicError('INVALID_CREDENTIALS', 'Wrong email or password.')
}
const fail = async (subject: string, address: string) =>
	limited({ subject, address }, wrong).catch((error: unknown) => error)
/** A failure from server code that is counted: no address (D-161). */
const serverFail = async (subject: string) =>
	limited({ subject }, wrong).catch((error: unknown) => error)
const tooMany = { code: 'TOO_MANY_ATTEMPTS' }

describe('networkOf', () => {
	it('counts an IPv6 address as its /64 network', () => {
		expect(networkOf('2001:db8:0:1::1')).toBe('2001:db8:0:1::/64')
		expect(networkOf('2001:0db8:0000:0001:ffff::2')).toBe('2001:db8:0:1::/64')
		expect(networkOf('2001:db8::')).toBe('2001:db8:0:0::/64')
		expect(networkOf('::1')).toBe('0:0:0:0::/64')
		expect(networkOf('fe80::1%en0')).toBe('fe80:0:0:0::/64')
		expect(networkOf('64:ff9b:1:2::1.2.3.4')).toBe('64:ff9b:1:2::/64')
	})

	it('counts an IPv4 address, mapped or not, as itself', () => {
		expect(networkOf('::ffff:192.0.2.1')).toBe('192.0.2.1')
		expect(networkOf('::FFFF:c000:0201')).toBe('192.0.2.1')
		expect(networkOf('0:0:0:0:0:ffff:192.0.2.1')).toBe('192.0.2.1')
		expect(networkOf('192.0.2.1')).toBe('192.0.2.1')
		expect(networkOf('')).toBe('')
	})
})

describe('the sign-in limit', () => {
	it('counts the addresses of one /64 network together', async () => {
		await server()
		for (let failure = 0; failure < 10; failure += 1) {
			await fail('ada@example.com', `2001:db8::${failure + 1}`)
		}
		expect(await fail('ada@example.com', '2001:db8::ff')).toMatchObject(tooMany)
		expect(await fail('ada@example.com', '2001:db9::1')).toMatchObject({
			code: 'INVALID_CREDENTIALS',
		})
	})

	it('refuses the 101st failure on an account from any address', async () => {
		await server()
		const now = Date.now()
		for (let failure = 0; failure < 100; failure += 1) {
			vi.spyOn(Date, 'now').mockReturnValue(now + failure * 1000)
			await fail('ada@example.com', `192.0.2.${failure}`)
		}
		vi.spyOn(Date, 'now').mockReturnValue(now + 100 * 1000)
		expect(await fail('ada@example.com', '198.51.100.1')).toMatchObject({
			...tooMany,
			details: { retryAfter: 800 },
		})
		const succeeded = await limited(
			{ subject: 'ada@example.com', address: '198.51.100.1' },
			async () => 'signed in',
		).catch((error: unknown) => error)
		expect(succeeded).toMatchObject(tooMany)
		expect(await fail('bob@example.com', '198.51.100.1')).toMatchObject({
			code: 'INVALID_CREDENTIALS',
		})
	})

	it('refuses the 101st failure from an address on any account', async () => {
		await server()
		const now = Date.now()
		for (let failure = 0; failure < 100; failure += 1) {
			vi.spyOn(Date, 'now').mockReturnValue(now + failure * 1000)
			await fail(`user${failure}@example.com`, '192.0.2.1')
		}
		vi.spyOn(Date, 'now').mockReturnValue(now + 100 * 1000)
		expect(await fail('ada@example.com', '192.0.2.1')).toMatchObject({
			...tooMany,
			details: { retryAfter: 800 },
		})
		expect(await fail('ada@example.com', '198.51.100.1')).toMatchObject({
			code: 'INVALID_CREDENTIALS',
		})
	})

	it.for([
		'10.0.0.5',
		'100.64.0.1',
		'169.254.1.1',
		'fd00::1',
		'fe80::1',
		'::ffff:127.0.0.1',
	])(
		'lets the nearby address %s fail on every account (D-405)',
		async (address) => {
			await server()
			for (let failure = 0; failure < 100; failure += 1) {
				await fail(`user${failure}@example.com`, address)
			}
			expect(await fail('ada@example.com', address)).toMatchObject({
				code: 'INVALID_CREDENTIALS',
			})
		},
	)

	it('lets a nearby address fail ten times on one account (D-405)', async () => {
		await server()
		for (let failure = 0; failure < 10; failure += 1) {
			await fail('ada@example.com', '10.0.0.5')
		}
		expect(await fail('ada@example.com', '10.0.0.5')).toMatchObject(tooMany)
	})

	it('retries after the later of the two limits', async () => {
		await server()
		const now = Date.now()
		for (let failure = 0; failure < 100; failure += 1) {
			vi.spyOn(Date, 'now').mockReturnValue(now + failure * 1000)
			const address = failure < 90 ? `192.0.2.${failure}` : '198.51.100.1'
			await fail('ada@example.com', address)
		}
		vi.spyOn(Date, 'now').mockReturnValue(now + 100 * 1000)
		// The address's tenth failure, at 90 s, ends after the account's first.
		expect(await fail('ada@example.com', '198.51.100.1')).toMatchObject({
			details: { retryAfter: 890 },
		})
	})

	it('without an address, counts the subject from anywhere, and fills no address', async () => {
		await server()
		for (let failure = 0; failure < 10; failure += 1) {
			await fail('ada', `192.0.2.${failure}`)
		}
		expect(await serverFail('ada')).toMatchObject(tooMany)
		for (let user = 0; user < 100; user += 1) {
			expect(await serverFail(`user${user}`)).toMatchObject({
				code: 'INVALID_CREDENTIALS',
			})
		}
		// A client whose transport has no address shares no count with them.
		expect(await fail('bob', '')).toMatchObject({
			code: 'INVALID_CREDENTIALS',
		})
		expect(await serverFail('user0')).toMatchObject({
			code: 'INVALID_CREDENTIALS',
		})
	})

	it('does not count an attempt the busy server refused', async () => {
		await server()
		const busy = await limited({ subject: 'ada', address: '::1' }, async () => {
			throw new PublicError('TOO_MANY_ATTEMPTS', 'The server is busy.')
		}).catch((error: unknown) => error)
		expect(busy).toMatchObject(tooMany)
		expect(await PasswordAttempt.count({}, M)).toBe(0)
	})

	// Read one after another, they cost every sign-in two round trips more.
	it('reads the three counts of an attempt at once', async () => {
		const database = memory()
		let reading = 0
		let peak = 0
		const adapter: Adapter = {
			...database,
			find: async (read) => {
				if (read.model !== PasswordAttempt.name) return database.find(read)
				reading += 1
				peak = Math.max(peak, reading)
				await new Promise((resolve) => setTimeout(resolve, 5))
				reading -= 1
				return database.find(read)
			},
		}
		const running = await started(undefined, adapter)
		stop = async () => running.app.stop()
		expect(await fail('ada', '2001:db8::1')).toMatchObject({
			code: 'INVALID_CREDENTIALS',
		})
		expect(peak).toBe(3)
	})
})

describe('the hashing queue', () => {
	it('leaves no computation waiting for a thread of libuv (D-316)', () => {
		expect(lanes).toBeLessThanOrEqual(
			threads(process.env['UV_THREADPOOL_SIZE']),
		)
	})

	it("reads libuv's thread count as libuv does", () => {
		expect(threads(undefined)).toBe(4)
		expect(threads('16')).toBe(16)
		expect(threads('0')).toBe(1)
		expect(threads('-3')).toBe(1)
		expect(threads('many')).toBe(1)
	})

	it(`runs ${lanes} at once, queues ${waiting} and refuses one more`, async () => {
		const results = await Promise.allSettled(
			Array.from({ length: lanes + waiting + 1 }, async () =>
				hashPassword('correct horse'),
			),
		)
		const refused = results.filter((result) => result.status === 'rejected')
		expect(refused).toHaveLength(1)
		expect(refused[0]).toMatchObject({
			reason: { ...tooMany, details: { retryAfter: 1 } },
		})
		expect(await hashPassword('correct horse')).toMatch(/^\$argon2id\$/)
	})

	it('keeps no dummy hash a busy server refused (D-113)', async () => {
		vi.resetModules()
		// A module of its own, so no other test computed its dummy first.
		const fresh = await import('./hash.ts')
		const busy = Array.from({ length: lanes + waiting }, async () =>
			fresh.hashPassword('correct horse'),
		)
		await expect(fresh.dummyHash()).rejects.toMatchObject(tooMany)
		await Promise.all(busy)
		expect(await fresh.dummyHash()).toMatch(/^\$argon2id\$/)
	})
})

describe('the sign-up limit', () => {
	it('refuses the eleventh sign-up from an address within one hour', async () => {
		const { url } = await server()
		const now = Date.now()
		const signUp = async (index: number) =>
			graphqlOf(url, signUpQuery, {
				input: {
					email: `user${index}@example.com`,
					password: 'correct horse',
					name: `User ${index}`,
				},
			})
		for (let index = 0; index < 10; index += 1) {
			vi.spyOn(Date, 'now').mockReturnValue(now + index * 1000)
			expect((await signUp(index)).body).not.toHaveProperty('errors')
		}
		vi.spyOn(Date, 'now').mockReturnValue(now + 10 * 1000)
		expect(JSON.stringify((await signUp(10)).body)).toContain(
			'"code":"TOO_MANY_ATTEMPTS","details":{"retryAfter":3590}',
		)
		vi.spyOn(Date, 'now').mockReturnValue(now + 60 * 60 * 1000)
		expect((await signUp(11)).body).not.toHaveProperty('errors')
		expect(await PasswordRequest.count({}, M)).toBe(10)
	})
})

describe('the hourly limits', () => {
	it('lets no more than three emails through when ten ask at once', async () => {
		await server()
		const asked = Array.from({ length: 10 }, async () =>
			hourly('email', 'ada', 3),
		)
		const allowed = (await Promise.all(asked)).filter((refused) => !refused)
		expect(allowed.length).toBeLessThanOrEqual(3)
		const where = { kind: 'email', subject: 'ada' }
		expect(await PasswordRequest.count({ where }, M)).toBe(allowed.length)
	})
})
