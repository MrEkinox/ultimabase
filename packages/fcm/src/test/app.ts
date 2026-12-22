// fcm's application for tests: a user model, auth, and a stand-in that
// reads callers from tokens as a request does.
import type { Auth, AuthApi } from '@ultimabase/auth'
import { authPlugin, defineUser } from '@ultimabase/auth'
import { httpPlugin } from '@ultimabase/http'
import type { Adapter, Caller, Logger, PluginTypes } from 'ultimabase'
import { defineApp, definePlugin, master, memory } from 'ultimabase'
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

interface Signing extends PluginTypes {
	readonly name: 'signing'
	readonly requires: Auth
}
const given: {
	auth?: AuthApi
	identify?: (request: Request) => Promise<Caller>
} = {}
export const signing = definePlugin<Signing>({
	name: 'signing',
	manifest: {
		name: 'signing',
		version: '1.0.0',
		peerDependencies: { ultimabase: '*' },
	},
	requires: { auth: authPlugin },
	api: ({ plugins, identify }) => {
		given.auth = plugins.auth
		given.identify = identify
	},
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
			signing.plugin(),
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
	/** A new device, registered from a new session of `userId`. */
	const device = async (userId: string): Promise<string> => {
		const fid = fake.device()
		await fcm.register(await signedIn(userId), fid)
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

/** The id of a caller's session. */
export const sessionIdOf = (caller: Caller): string =>
	(caller.kind === 'user' ? caller.session?.id : undefined) ?? ''

/** A user's caller from a new session, as a request reads it. */
export async function signedIn(userId: string): Promise<Caller> {
	const { auth, identify } = given
	if (auth === undefined || identify === undefined) {
		throw new Error('The application is not started.')
	}
	const { token } = await auth.signIn(userId)
	return identify(
		new Request('http://localhost/', {
			headers: { authorization: `Bearer ${token}` },
		}),
	)
}

/** Ends every session of a user. */
export async function revoked(userId: string): Promise<void> {
	await given.auth?.revokeSessions(userId)
}
