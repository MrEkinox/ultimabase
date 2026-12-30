// fcm (D-474): a device's registration, and a send to one device and to
// twenty, on the fake Firebase project: no key, no network. The time is the
// plugin's, its reads and its messages, not Google's.
import { authPlugin } from '@ultimabase/auth'
import { openSession } from '@ultimabase/auth/testing'
import { fcm, fcmPlugin } from '@ultimabase/fcm'
import { fakeFcm } from '@ultimabase/fcm/testing'
import { httpPlugin } from '@ultimabase/http'
import { defineApp } from 'ultimabase'
import { User } from '../../packages/fcm/src/test/app.ts'
import type { Case, Suite } from './shared.ts'
import { M } from './shared.ts'

const fake = fakeFcm()
const message = { title: 'New message', body: 'Ada wrote.', tag: 'chat-1' }

/** The id of a new user with `count` devices, each of its own session. */
async function owner(email: string, count: number): Promise<string> {
	const user = await User.create({ data: { email } }, M)
	for (let index = 0; index < count; index += 1) {
		const { caller } = await openSession(user)
		await fcm.register(caller, fake.device())
	}
	return user.id
}

async function cases(): Promise<readonly Case[]> {
	const one = await owner('one@example.com', 1)
	const twenty = await owner('twenty@example.com', 20)
	const phone = await User.create({ data: { email: 'caller@example.com' } }, M)
	const { caller } = await openSession(phone)
	return [
		{
			name: 'fcm.register, a new device of a session',
			prepare: async () => fake.device(),
			run: async (fid) => fcm.register(caller, fid),
		},
		{
			name: 'fcm.send, to 1 device',
			run: async () => fcm.send([one], message),
		},
		{
			name: 'fcm.send, to 20 devices',
			run: async () => fcm.send([twenty], message),
		},
	]
}

export const fcmSuite: Suite = {
	plugin: 'fcm',
	with: {
		app: (database, logger) =>
			defineApp({
				database,
				plugins: [
					httpPlugin({ port: 0 }),
					authPlugin(),
					fcmPlugin({ serviceAccount: fake.serviceAccount }),
				],
				models: [User],
				logger,
			}),
		cases,
	},
}
