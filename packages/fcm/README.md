# @ultimabase/fcm

Push notifications for UltimaBase through Firebase Cloud Messaging: one call notifies every browser, iPhone and Android phone a user signed in on. Each device is tied to its session, so a sign-out, a revocation or an expiry stops its notifications. It calls FCM's HTTP v1 API with `node:crypto` and `fetch`, without `firebase-admin` or any other dependency.

```bash
npm i @ultimabase/fcm
```

Documentation: [Push notifications](https://ultimabase.dev/docs/fcm). The full example, with its tests: [`examples/fcm`](https://github.com/MrEkinox/ultimabase/tree/main/examples/fcm).
