// The application's own functions around fcm: the plugin adds none, so the
// application names them and sets their rules.
import { isAuthenticated, signedInRun } from '@ultimabase/auth'
import { fcm } from '@ultimabase/fcm'
import { defineFunction } from 'ultimabase'
import { z } from 'zod'

//#region register
// Saves the device of the caller's session; false without a service account.
export const registerDevice = defineFunction({
	name: 'registerDevice',
	input: z.object({ fid: z.string() }),
	output: z.boolean(),
	run: signedInRun(({ caller, input }) => fcm.register(caller, input.fid)),
}).with({ access: isAuthenticated })

// Turns notifications off on this device only.
export const unregisterDevice = defineFunction({
	name: 'unregisterDevice',
	run: signedInRun(({ caller }) => fcm.unregister(caller)),
}).with({ access: isAuthenticated })
//#endregion

//#region send
// A "send me a test" button. A job calls fcm.send the same way, after the
// application's own filters, as the user's settings.
export const testPush = defineFunction({
	name: 'testPush',
	output: z.object({ sent: z.int(), gone: z.int(), failed: z.int() }),
	run: signedInRun(({ user }) =>
		fcm.send(
			[user.id],
			{
				title: 'Notifications are on',
				body: 'This device receives them.',
				url: '/settings',
				tag: 'test',
			},
			// Dropped if the device stays offline a minute: a test is for now.
			{ ttl: 60 },
		),
	),
}).with({ access: isAuthenticated })
//#endregion
