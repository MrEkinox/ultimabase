// auth's application for tests (D-112, D-113): a user model, a sign-in
// method's stand-in, and the requests a client sends.
import { graphql, graphqlPlugin } from '@ultimabase/graphql'
import type { Http } from '@ultimabase/http'
import { clientOf, httpPlugin, routes } from '@ultimabase/http'
import type {
	Adapter,
	Caller,
	Client,
	ExposedFunction,
	Logger,
	PluginTypes,
} from 'ultimabase'
import {
	allow,
	copyOf,
	defineApp,
	definePlugin,
	master,
	memory,
} from 'ultimabase'
import { AuthAccount } from '../accounts.ts'
import type { Auth, AuthApi, AuthOptions } from '../index.ts'
import { authPlugin, defineUser, signedIn } from '../index.ts'
import { AuthSession } from '../sessions.ts'

export const M = { as: master }
export const day = 24 * 60 * 60 * 1000

// Each user reads their own row, but never its note.
export const User = defineUser({
	name: 'User',
	use: [graphql()],
	fields: (f) => ({
		email: f.string({ unique: true }),
		note: f.string({ optional: true }).with({
			access: { read: allow.private },
		}),
	}),
}).with({
	access: {
		read: signedIn('user', ({ user, where }) => where({ id: user.id })),
	},
})
// A second user model, of its own kind (D-411).
export const StaffMember = defineUser({
	name: 'StaffMember',
	kind: 'staff',
	use: [graphql()],
	fields: (f) => ({ email: f.string({ unique: true }) }),
}).with({
	access: {
		read: signedIn('staff', ({ user, where }) => where({ id: user.id })),
	},
})
/** auth's sessions and accounts of `User`: its models' copies (D-411). */
export const UserAuthSession = copyOf(AuthSession, 'User')
export const UserAuthAccount = copyOf(AuthAccount, 'User')

const manifest = {
	name: 'signing',
	version: '1.0.0',
	peerDependencies: { ultimabase: '*' },
}
interface Signing extends PluginTypes {
	readonly name: 'signing'
	readonly requires: Http | Auth
}
/** What the stand-in was given: auth's API, the functions and `identify`. */
export const given: {
	auth?: AuthApi
	identify?: (request: Request) => Promise<Caller>
	functions: readonly ExposedFunction[]
} = { functions: [] }
// A sign-in method's stand-in: it trusts the id it is sent.
const signing = definePlugin<Signing>({
	name: 'signing',
	manifest,
	requires: { http: httpPlugin, auth: authPlugin },
	start: ({ functions }) => {
		given.functions = functions
	},
	api: ({ plugins, identify }) => {
		given.auth = plugins.auth
		given.identify = identify
		plugins.http.mount(
			routes()
				.get('/caller', (c) => c.json(c.var.caller))
				.post('/sign-in', async (c) => {
					const { id, model = 'User' } = await c.req.json<{
						id: string
						model?: string
					}>()
					const { client, sent } = clientOf(c)
					const opened = await plugins.auth.signIn(model, id, client)
					return sent(c.json({ token: opened.token }))
				})
				.post('/revoke', async (c) => {
					const { id } = await c.req.json<{ id: string }>()
					await plugins.auth.revokeSessions('User', id)
					return c.body(null, 204)
				}),
		)
	},
})

export function listening(lines: string[], warnings: string[] = []): Logger {
	const logger: Logger = {
		info: (first) => {
			if (typeof first === 'string') lines.push(first)
		},
		warn: (first) => {
			if (typeof first === 'string') warnings.push(first)
		},
		error: () => undefined,
		child: () => logger,
	}
	return logger
}

/** A started application on a free port, with a signed-up user. */
export async function started(
	database: Adapter = memory(),
	plugins: Parameters<typeof defineApp>[0]['plugins'] = [],
	options: AuthOptions = {},
	models: Parameters<typeof defineApp>[0]['models'] = [User],
) {
	const lines: string[] = []
	const warnings: string[] = []
	const app = defineApp({
		database,
		plugins: [
			httpPlugin({ port: 0, drain: 0 }),
			graphqlPlugin(),
			authPlugin(options),
			signing.plugin(),
			...(plugins ?? []),
		],
		models,
		logger: listening(lines, warnings),
	})
	await app.start()
	const line = lines.find((first) => first.startsWith('Listening on')) ?? ''
	const url = line.replace(/^Listening on (.*)\.$/, '$1')
	const ada = await User.create({ data: { email: 'ada@example.com' } }, M)
	return { app, url, ada, warnings }
}

/** Signs `id` of `model` in: its token, and the cookie the response sets. */
export async function signIn(
	url: string,
	id: string,
	headers: Record<string, string> = {},
	model = 'User',
) {
	const response = await fetch(`${url}/sign-in`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...headers },
		body: JSON.stringify({ id, model }),
	})
	const body: unknown = await response.json()
	const token = String(Reflect.get(Object(body), 'token'))
	return { token, setCookie: response.headers.get('set-cookie') }
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` })

/** How auth refuses signing in or out over a WebSocket (D-354). */
export const overSocket = {
	code: 'BAD_REQUEST',
	message: 'Signing in or out needs HTTP.',
}
const unset = () => {
	throw new Error('A WebSocket cannot set a cookie.')
}
/** A GraphQL socket's client: it reads the cookie `token`, sets none. */
export const socket = (token: string): Client => ({
	address: '',
	cookies: {
		settable: false,
		get: (name) => (name === 'ultimabase_session' ? token : undefined),
		set: unset,
		clear: unset,
	},
})
export const cookie = (token: string) => ({
	cookie: `ultimabase_session=${token}`,
})

export async function callerOf(url: string, headers: Record<string, string>) {
	const response = await fetch(`${url}/caller`, { headers })
	const body: unknown = await response.json()
	return { status: response.status, body }
}

/** A GraphQL request's status, body and the cookies its response sets. */
export async function graphqlOf(
	url: string,
	query: string,
	headers: Record<string, string> = {},
) {
	const response = await fetch(`${url}/graphql`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...headers },
		body: JSON.stringify({ query }),
	})
	const body: unknown = await response.json()
	return {
		status: response.status,
		body,
		setCookie: response.headers.getSetCookie(),
	}
}

/** The function `name` of the running application. */
export function functionNamed(name: string): ExposedFunction {
	const found = given.functions.find((fn) => fn.name === name)
	if (found === undefined) throw new Error(`No function ${name}.`)
	return found
}
