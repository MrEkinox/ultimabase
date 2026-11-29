// sentry (D-361): a list and a create in a request's span, with the plugin's
// spans, beside the same request span without them. Sentry sends to a
// transport that keeps nothing: no network. It runs last, as `Sentry.init`
// holds for the whole process.
import * as Sentry from '@sentry/node'
import { sentryPlugin } from '@ultimabase/sentry'
import { allow, defineApp, defineModel } from 'ultimabase'
import { asUser } from '../../packages/testing/src/as-user.ts'
import type { Case, Suite } from './shared.ts'
import { M } from './shared.ts'

const U = { as: asUser({ id: '00000000-0000-4000-8000-000000000000' }) }

const Post = defineModel({
	name: 'Post',
	fields: (f) => ({ title: f.string() }),
}).with({ access: allow.public })

let initialized = false

function init(): void {
	if (initialized) return
	initialized = true
	Sentry.init({
		dsn: 'https://key@sentry.invalid/1',
		defaultIntegrations: false,
		tracesSampleRate: 1,
		transport: (options) => Sentry.createTransport(options, async () => ({})),
		beforeSend: () => null,
	})
}

const inRequest = async <T>(work: () => Promise<T>): Promise<T> =>
	Sentry.startSpan({ name: 'request' }, work)

async function cases(): Promise<readonly Case[]> {
	const data = Array.from({ length: 50 }, (_, index) => ({
		title: `post ${index}`,
	}))
	await Post.createMany({ data }, M)
	return [
		{
			name: 'findMany, 25 rows, in a request span',
			run: async () => inRequest(async () => Post.findMany({ take: 25 }, U)),
		},
		{
			name: 'create, in a request span',
			run: async () =>
				inRequest(async () => Post.create({ data: { title: 'new' } }, U)),
		},
	]
}

export const sentrySuite: Suite = {
	plugin: 'sentry',
	with: {
		app: (database, logger) => {
			init()
			return defineApp({
				database,
				plugins: [sentryPlugin()],
				models: [Post],
				logger,
			})
		},
		cases,
	},
	without: {
		app: (database, logger) => {
			init()
			return defineApp({ database, models: [Post], logger })
		},
		cases,
	},
}
