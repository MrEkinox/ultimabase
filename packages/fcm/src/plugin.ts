// `fcmPlugin()` (D-474): the devices users signed in on, and the service
// account that sends to them. It shows nothing to any transport.
import type { Auth } from '@ultimabase/auth'
import { authPlugin } from '@ultimabase/auth'
import type { PluginOf, PluginTypes } from 'ultimabase'
import { definePlugin } from 'ultimabase'
import manifest from '../package.json' with { type: 'json' }
import { FcmDevice } from './device.ts'
import { googleOf } from './google.ts'
import type { FcmOptions } from './options.ts'
import { accountOf } from './options.ts'
import { useRunning } from './running.ts'

/** fcm's types (D-57). */
export interface Fcm extends PluginTypes {
	readonly name: 'fcm'
	readonly requires: Auth
	readonly appOptions: FcmOptions
}

const definition = definePlugin<Fcm>({
	name: 'fcm',
	manifest,
	requires: { auth: authPlugin },
	models: [FcmDevice],
	start: ({ options, plugins, logger }) => {
		const account = accountOf(options)
		if (account === undefined) {
			logger.warn(
				'fcmPlugin() has no service account: devices are not registered and nothing is sent.',
			)
		}
		const google = account === undefined ? undefined : googleOf(account)
		useRunning({ google, auth: plugins.auth, logger })
	},
	stop: () => {
		useRunning(undefined)
	},
})

/** Push notifications through Firebase Cloud Messaging (D-474). */
export const fcmPlugin: PluginOf<Fcm> = definition.plugin
