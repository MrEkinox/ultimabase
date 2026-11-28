// The application: a GraphQL API over HTTP, with sign-up and sign-in.
import { authPlugin } from '@ultimabase/auth'
import { graphqlPlugin } from '@ultimabase/graphql'
import { httpPlugin } from '@ultimabase/http'
import { passwordPlugin } from '@ultimabase/password'
import { realtimePlugin } from '@ultimabase/realtime'
import { defineApp, memory } from 'ultimabase'
import { sendEmail } from './mail.ts'
import { Poll, Post, Vote } from './models.ts'
import { Ban, onSignIn, SignInRecord } from './moderation.ts'
import { User } from './user.ts'

export const app = defineApp({
	// Kept in memory, so the example needs no database.
	database: memory(),
	//#region plugins
	plugins: [
		// Listens on PORT, or 3000.
		httpPlugin(),
		graphqlPlugin(),
		// Sessions, and the caller of each request; onSignIn refuses a banned
		// user and records each sign-in.
		authPlugin({ onSignIn }),
		// A user signs up with an email, a password and a name, and receives
		// the reset and verification emails sendEmail sends. A new password
		// in a known data breach is refused.
		passwordPlugin({ signUp: ['name'], sendEmail, breached: true }),
		//#region live-viewer
		// auth's viewer query is live: a subscription to it sends the user
		// again when a write changes them, as their email verified.
		realtimePlugin({ liveFunctions: ['auth.viewer'] }),
		//#endregion
	],
	//#endregion
	models: [User, Post, Poll, Vote, Ban, SignInRecord],
	//#region master-key
	// A request with this key in `x-ultimabase-master-key` acts as Master, so
	// a script can make an editor; unset, no request can.
	masterKey: process.env['MASTER_KEY'],
	//#endregion
})
