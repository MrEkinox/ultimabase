//#region init
// Imported first, before the application: it imports none of its modules.
import * as Sentry from '@sentry/node'

Sentry.init({
	dsn: process.env['SENTRY_DSN'],
	// One request in ten makes a trace; every error makes an issue.
	tracesSampleRate: 0.1,
	// The server's two middlewares each last as long as their request: no
	// span of theirs. The application's own middlewares keep theirs.
	ignoreSpans: [{ op: 'middleware', name: /^ultimabase/ }],
})
//#endregion
