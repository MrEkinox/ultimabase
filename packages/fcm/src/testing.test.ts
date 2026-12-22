// `fakeFcm()` (D-474 point 9): a Firebase project in memory answers as FCM.
import { expect, it } from 'vitest'
import { googleOf } from './google.ts'
import { accountOf } from './options.ts'
import { fakeFcm } from './testing.ts'

/** The connection of `fake`'s own service account. */
function connected(fake: ReturnType<typeof fakeFcm>) {
	const account = accountOf({ serviceAccount: fake.serviceAccount })
	if (account === undefined) throw new Error('No service account.')
	return googleOf(account)
}

it('answers for its own devices, and as FCM for the others', async () => {
	const fake = fakeFcm()
	const other = fakeFcm()
	const google = connected(fake)
	const token = await google.token()
	const status = async (fid: string, bearer = token) => {
		const message = { fid, notification: { title: 'Hi', body: 'You' } }
		return (await google.send(bearer, JSON.stringify({ message }))).status
	}
	const fid = fake.device()
	expect(await status(fid)).toBe(200)
	expect(await status(other.device())).toBe(404)
	expect(await status(fid, 'another')).toBe(401)
	fake.fails(fid)
	expect(await status(fid)).toBe(503)
	fake.gone(fid)
	expect(await status(fid)).toBe(404)
	expect(fake.messages).toMatchObject([{ fid, title: 'Hi', body: 'You' }])
	expect(other.messages).toStrictEqual([])
	fake.close()
	other.close()
})

it('refuses a device it did not give', () => {
	const fake = fakeFcm()
	const message = 'This device is not one fakeFcm().device() gave.'
	expect(() => fake.gone('unknown')).toThrow(message)
	expect(() => fake.fails('unknown')).toThrow(message)
	fake.close()
})
