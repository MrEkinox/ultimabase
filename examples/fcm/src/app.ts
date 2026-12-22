// The application: REST over HTTP, password sign-in, and notifications.
//#region plugin
import { authPlugin } from '@ultimabase/auth'
import { fcmPlugin } from '@ultimabase/fcm'
import { httpPlugin } from '@ultimabase/http'
import { passwordPlugin } from '@ultimabase/password'
import { restPlugin } from '@ultimabase/rest'
import { defineApp, memory } from 'ultimabase'
import { registerDevice, testPush, unregisterDevice } from './functions.ts'
import { User } from './user.ts'

// The JSON key the Firebase console downloads. Without it the application
// starts, warns once, and sends nothing.
const notifications = fcmPlugin({
	serviceAccount: process.env['FCM_SERVICE_ACCOUNT'],
})
//#endregion

//#region app
export const app = defineApp({
	// Kept in memory, so the example needs no database.
	database: memory(),
	// Listens on PORT, or 3000; fcm needs auth's sessions.
	plugins: [
		httpPlugin(),
		restPlugin(),
		authPlugin(),
		passwordPlugin(),
		notifications,
	],
	models: [User],
	functions: [registerDevice, unregisterDevice, testPush],
})
//#endregion
