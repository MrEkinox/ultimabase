// The browser's side: registers this browser for the signed-in user, or
// turns its notifications off. `token` is the session's, from signIn.
import { initializeApp } from 'firebase/app'
import {
	getMessaging,
	onRegistered,
	register,
	unregister,
} from 'firebase/messaging'
import { config, vapidKey } from './firebase.ts'

/** Calls a function of the application's REST API. */
async function call(name: string, token: string, body: object): Promise<void> {
	const response = await fetch(`/api/functions/${name}`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			authorization: `Bearer ${token}`,
		},
		body: JSON.stringify(body),
	})
	if (!response.ok) throw new Error(`${name} answered ${response.status}.`)
}

//#region register
const app = initializeApp(config)

// On a click: the browser asks the user first.
export async function enableNotifications(token: string): Promise<boolean> {
	if ((await Notification.requestPermission()) !== 'granted') return false
	const messaging = getMessaging(app)
	// Firebase gives the device's ID now, and again when it changes.
	onRegistered(messaging, (fid) => {
		void call('registerDevice', token, { fid })
	})
	const serviceWorkerRegistration =
		await navigator.serviceWorker.register('/sw.js')
	await register(messaging, { vapidKey, serviceWorkerRegistration })
	return true
}

export async function disableNotifications(token: string): Promise<void> {
	await call('unregisterDevice', token, {})
	await unregister(getMessaging(app))
}
//#endregion
