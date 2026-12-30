// fcm's application for tests: a user model and auth.
import { authPlugin, defineUser } from '@ultimabase/auth'
import { openSession } from '@ultimabase/auth/testing'
import { httpPlugin } from '@ultimabase/http'
import type { Adapter, Logger } from 'ultimabase'
import { defineApp, master, memory } from 'ultimabase'
import { FcmDevice } from '../device.ts'
import { fcm } from '../fcm.ts'
import { fcmPlugin } from '../plugin.ts'
import type { FakeFcm } from '../testing.ts'
import { fakeFcm } from '../testing.ts'

export const M = { as: master }

export const User = defineUser({
	name: 'User',
	fields: (f) => ({ email: f.string({ unique: true }) }),
})

type Logged = readonly [level: string, fields: unknown, text?: string]

/** Keeps what the application logs at warn and error levels. */
function listening(logs: Logged[]): Logger {
	const at = (level: string) => (first: string | object, text?: string) => {
		logs.push(text === undefined ? [level, first] : [level, first, text])
	}
	const logger: Logger = {
		info: () => undefined,
		warn: at('warn'),
		error: at('error'),
		child: () => logger,
	}
	return logger
}

/** A started application sending to a fake project, and a user. */
export async function started(
	serviceAccount?: 'none',
	database: Adapter = memory(),
) {
	const logs: Logged[] = []
	const fake: FakeFcm = fakeFcm()
	const app = defineApp({
		database,
		plugins: [
			httpPlugin({ port: 0, drain: 0 }),
			authPlugin(),
			fcmPlugin({
				serviceAccount:
					serviceAccount === 'none' ? undefined : fake.serviceAccount,
			}),
		],
		models: [User],
		logger: listening(logs),
	})
	await app.start()
	const ada = await User.create({ data: { email: 'ada@example.com' } }, M)
	/** A new device, registered from a new session of `user`. */
	const device = async (user: { readonly id: string }): Promise<string> => {
		const fid = fake.device()
		const { caller } = await openSession(user)
		await fcm.register(caller, fid)
		return fid
	}
	const stop = async () => {
		fake.close()
		await app.stop()
	}
	return { ada, fake, logs, device, stop }
}

/** Each saved device, in order of FID. */
export const saved = async () =>
	(
		await FcmDevice.findMany(
			{
				select: { sessionId: true, fid: true, user: { select: { id: true } } },
				orderBy: { fid: 'asc' },
			},
			M,
		)
	).map(({ sessionId, fid, user }) => ({ sessionId, fid, user: user?.id }))
