// Devices on PostgreSQL (D-474 point 4): the SDK gives its FID in each tab
// at once, so registrations of one device race.
import { openSession } from '@ultimabase/auth/testing'
import { describe, expect, it } from 'vitest'
import { fcm } from './fcm.ts'
import { M, saved, started, User } from './test/app.ts'
import { database, urls } from './test/postgres.ts'

for (const url of urls) {
	describe(`on ${new URL(url).port}`, () => {
		it('registers one device from several tabs at once', async () => {
			const { ada, fake, stop } = await started(undefined, database(url))
			try {
				const { caller } = await openSession(ada)
				for (let round = 0; round < 20; round += 1) {
					const fid = fake.device()
					const tabs = Array.from({ length: 8 }, async () =>
						fcm.register(caller, fid),
					)
					expect(await Promise.all(tabs)).toStrictEqual(tabs.map(() => true))
					expect(await saved()).toMatchObject([{ fid }])
				}
			} finally {
				await stop()
			}
		})

		it('gives one device to one session when two take it at once', async () => {
			const { ada, fake, stop } = await started(undefined, database(url))
			try {
				const bob = await User.create({ data: { email: 'bob@example.com' } }, M)
				const callers = [
					(await openSession(ada)).caller,
					(await openSession(bob)).caller,
				]
				for (let round = 0; round < 20; round += 1) {
					const fid = fake.device()
					const both = callers.map(async (caller) => fcm.register(caller, fid))
					expect(await Promise.all(both)).toStrictEqual([true, true])
					const holders = (await saved()).filter((each) => each.fid === fid)
					expect(holders).toHaveLength(1)
				}
			} finally {
				await stop()
			}
		})

		it('refuses no device of a session that registers two at once', async () => {
			const { ada, fake, stop } = await started(undefined, database(url))
			try {
				const { caller } = await openSession(ada)
				for (let round = 0; round < 20; round += 1) {
					const both = [fake.device(), fake.device()].map(async (fid) =>
						fcm.register(caller, fid),
					)
					expect(await Promise.all(both)).toStrictEqual([true, true])
				}
				// The next one replaces them.
				const fid = fake.device()
				await fcm.register(caller, fid)
				expect(await saved()).toMatchObject([{ fid }])
			} finally {
				await stop()
			}
		})

		it('sends to the live devices of the users, and deletes the rest', async () => {
			const app = await started(undefined, database(url))
			const { ada, fake, device, stop } = app
			try {
				const kept = await device(ada)
				fake.gone(await device(ada))
				const message = { title: 'New message', body: 'Hello' }
				expect(await fcm.send([ada.id], message)).toStrictEqual({
					sent: 1,
					gone: 1,
					failed: 0,
				})
				expect(await saved()).toMatchObject([{ fid: kept }])
			} finally {
				await stop()
			}
		})
	})
}
