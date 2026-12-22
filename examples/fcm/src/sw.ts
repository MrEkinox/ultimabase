// The service worker, which the front end builds and serves at /sw.js: it
// shows each message, and opens its page on a click. It holds no Firebase
// code, whose own worker shows nothing while a tab is visible.
import { z } from 'zod'

declare const self: ServiceWorkerGlobalScope

//#region worker
// What FCM gives a browser for fcm.send's message.
const Message = z.object({
	notification: z.object({
		title: z.string(),
		body: z.string(),
		tag: z.string().optional(),
	}),
	data: z.object({ url: z.string().optional() }).optional(),
})

self.addEventListener('push', (event) => {
	const { notification, data } = Message.parse(event.data?.json())
	event.waitUntil(
		self.registration.showNotification(notification.title, {
			body: notification.body,
			tag: notification.tag ?? '',
			data: data?.url ?? '/',
		}),
	)
})

self.addEventListener('notificationclick', (event) => {
	event.notification.close()
	event.waitUntil(self.clients.openWindow(String(event.notification.data)))
})
//#endregion
