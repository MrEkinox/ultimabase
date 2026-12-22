// The requests to Google (D-474 point 1): the access token a service account
// signs for, and each message. A fake project answers for its own account.
import { sign } from 'node:crypto'
import { at, parsed } from './json.ts'
import type { ServiceAccount } from './options.ts'

const tokens = 'https://oauth2.googleapis.com/token'
const scope = 'https://www.googleapis.com/auth/firebase.messaging'

/** A request's answer: its status, and its JSON body. */
export interface Answer {
	readonly status: number
	readonly body: unknown
}

/** Answers a POST of `body` to `url`. */
export type Post = (
	url: string,
	headers: Readonly<Record<string, string>>,
	body: string,
) => Promise<Answer>

const network: Post = async (url, headers, body) => {
	const response = await fetch(url, {
		method: 'POST',
		headers,
		body,
		// Google answers; a redirect would carry the token elsewhere.
		redirect: 'error',
		signal: AbortSignal.timeout(10_000),
	})
	return { status: response.status, body: parsed(await response.text()) }
}

/** How long FCM may not know a device that has just registered. */
const settling = 10 * 60_000

const fakes = new Map<
	string,
	{ readonly post: Post; readonly settles: number }
>()

/**
 * Answers for the project `projectId`, until the returned call. A fake knows
 * its devices at once, unless `settles` says how long it may not.
 */
export function addFake(
	projectId: string,
	post: Post,
	settles = 0,
): () => void {
	fakes.set(projectId, { post, settles })
	return () => {
		fakes.delete(projectId)
	}
}

const encoded = (value: object): string =>
	Buffer.from(JSON.stringify(value)).toString('base64url')

/** The signed request for an access token (RFC 7523). */
function assertion({ email, key }: ServiceAccount): string {
	const now = Math.floor(Date.now() / 1000)
	const claims = { iss: email, scope, aud: tokens, iat: now, exp: now + 3600 }
	const signed = `${encoded({ alg: 'RS256', typ: 'JWT' })}.${encoded(claims)}`
	const signature = sign('sha256', Buffer.from(signed), key)
	return `${signed}.${signature.toString('base64url')}`
}

/** Google refused the service account; it never quotes the account. */
class AccountRefused extends Error {}

interface Token {
	readonly value: string
	/** When another is asked for, in milliseconds. */
	readonly until: number
}

/** The connection to FCM of one service account. */
export interface Google {
	/** An access token, kept until it nearly expires. */
	token(): Promise<string>
	/** Sends one message. */
	send(token: string, message: string): Promise<Answer>
	/** For how many milliseconds a new device may be unknown to FCM. */
	settles(): number
	/** Forgets `token`, which FCM refused. */
	forget(token: string): void
}

export function googleOf(account: ServiceAccount): Google {
	const { projectId } = account
	const post: Post = async (url, headers, body) =>
		(fakes.get(projectId)?.post ?? network)(url, headers, body)
	const messages = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`

	const asked = async (): Promise<Token> => {
		const form = new URLSearchParams({
			grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
			assertion: assertion(account),
		})
		const { status, body } = await post(
			tokens,
			{ 'content-type': 'application/x-www-form-urlencoded' },
			form.toString(),
		)
		const value = at(body, 'access_token')
		const seconds = at(body, 'expires_in')
		if (typeof value !== 'string' || typeof seconds !== 'number') {
			const code = at(body, 'error')
			throw new AccountRefused(
				`Google gave no access token: ${typeof code === 'string' ? code : status}.`,
			)
		}
		// Five minutes early: a long send keeps the token it started with.
		return { value, until: Date.now() + (seconds - 300) * 1000 }
	}

	let held: Token | undefined
	let asking: Promise<Token> | undefined
	return {
		token: async () => {
			if (held !== undefined && Date.now() < held.until) return held.value
			// Sends that start together share one request.
			asking ??= asked().finally(() => {
				asking = undefined
			})
			held = await asking
			return held.value
		},
		send: async (token, message) =>
			post(
				messages,
				{
					authorization: `Bearer ${token}`,
					'content-type': 'application/json',
				},
				message,
			),
		settles: () => fakes.get(projectId)?.settles ?? settling,
		forget: (token) => {
			if (held?.value === token) held = undefined
		},
	}
}
