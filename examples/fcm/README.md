# FCM

Push notifications through Firebase Cloud Messaging (`fcmPlugin()`): a
browser or a phone registers for its signed-in user, and the server notifies
each device of a user. Each device belongs to a session, so a sign-out stops
its notifications.

- `src/functions.ts`: the application's functions, which save a device,
  forget it, and send a test.
- `src/app.ts`: the application, with the service account from its
  environment.
- `src/app.test.ts`: sign-up, registration and messages, kept in memory.
- `src/notifications.ts`: the browser's registration, with Firebase's SDK.
- `src/sw.ts`: the service worker, which shows each message; the front end
  builds it and serves it at `/sw.js`.

`yarn start` serves the application on http://localhost:3000; without
`FCM_SERVICE_ACCOUNT`, the JSON key the Firebase console downloads, it starts
and warns. `yarn vitest examples/fcm` runs its tests.
