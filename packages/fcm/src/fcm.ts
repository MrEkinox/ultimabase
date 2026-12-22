// `fcm` (D-474): what an application's functions and jobs call.
import type { Caller } from 'ultimabase'
import type { FcmMessage, SendOptions } from './message.ts'
import { register, unregister } from './register.ts'
import type { Sent } from './send.ts'
import { send } from './send.ts'

/** Registers devices and sends to them, while the application runs. */
export interface FcmApi {
	/**
	 * Saves the device of the caller's session, by its Firebase installation
	 * ID; `false` without a service account.
	 */
	register(caller: Caller, fid: string): Promise<boolean>
	/** Deletes the device of the caller's session. */
	unregister(caller: Caller): Promise<void>
	/** Sends `message` to each device of `userIds`. */
	send(
		userIds: readonly string[],
		message: FcmMessage,
		options?: SendOptions,
	): Promise<Sent>
}

export const fcm: FcmApi = { register, unregister, send }
