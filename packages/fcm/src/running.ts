// The running plugin's state, which `fcm` reads: one application runs at a
// time in a realm.
import type { AuthApi } from '@ultimabase/auth'
import type { Logger } from 'ultimabase'
import type { Google } from './google.ts'

/** What the plugin holds while the application runs. */
export interface Running {
	/** `undefined` without a service account: nothing is registered or sent. */
	readonly google: Google | undefined
	readonly auth: AuthApi
	readonly logger: Logger
}

let running: Running | undefined

export const useRunning = (state: Running | undefined): void => {
	running = state
}

/** The running plugin; a call before the application starts is a bug. */
export function runningOf(entry: string): Running {
	if (running === undefined) {
		throw new Error(`${entry} runs while an application with fcmPlugin() runs.`)
	}
	return running
}
