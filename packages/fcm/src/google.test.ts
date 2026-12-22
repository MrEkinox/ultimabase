// The requests to Google (D-474 point 1), from a service account whose
// project is no fake's: what `fetch` is given.
import { createPublicKey, verify } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { googleOf } from './google.ts'
import { accountOf } from './options.ts'
import { fakeFcm } from './testing.ts'

afterEach(() => {
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})

/** The service account of a project that is no longer a fake's. */
function account() {
	const fake = fakeFcm()
	fake.close()
	const read = accountOf({ serviceAccount: fake.serviceAccount })
	if (read === undefined) throw new Error('No service account.')
	return read
}

/** `fetch`, answering each request in turn. */
function answering(...answers: readonly Response[]) {
	const fetched = vi.fn<typeof fetch>()
	for (const answer of answers) fetched.mockResolvedValueOnce(answer)
	vi.stubGlobal('fetch', fetched)
	return fetched
}

/** A part of a JWT. */
const read = (part: string): unknown =>
	JSON.parse(Buffer.from(part, 'base64url').toString())

it('exchanges a request the account signed for an access token', async () => {
	const signer = account()
	const fetched = answering(
		Response.json({ access_token: 'ya29', expires_in: 3599 }),
	)
	const before = Math.floor(Date.now() / 1000)
	expect(await googleOf(signer).token()).toBe('ya29')
	const [url, init] = fetched.mock.calls[0] ?? []
	expect(url).toBe('https://oauth2.googleapis.com/token')
	expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
	const form = new URLSearchParams(
		typeof init?.body === 'string' ? init.body : '',
	)
	expect(form.get('grant_type')).toBe(
		'urn:ietf:params:oauth:grant-type:jwt-bearer',
	)
	const [header = '', claims = '', signature = ''] = (
		form.get('assertion') ?? ''
	).split('.')
	expect(read(header)).toStrictEqual({ alg: 'RS256', typ: 'JWT' })
	const issued: unknown = expect.toSatisfy(
		(at: number) => at >= before && at <= before + 5,
	)
	const expiry: unknown = expect.toSatisfy(
		(at: number) => at >= before + 3600 && at <= before + 3605,
	)
	expect(read(claims)).toStrictEqual({
		iss: signer.email,
		scope: 'https://www.googleapis.com/auth/firebase.messaging',
		aud: 'https://oauth2.googleapis.com/token',
		iat: issued,
		exp: expiry,
	})
	const signed = verify(
		'sha256',
		Buffer.from(`${header}.${claims}`),
		createPublicKey(signer.key),
		Buffer.from(signature, 'base64url'),
	)
	expect(signed).toBe(true)
})

it('posts a message to the project, with the token', async () => {
	const signer = account()
	const fetched = answering(Response.json({ name: 'sent' }))
	const message = JSON.stringify({ message: { fid: 'a' } })
	expect(await googleOf(signer).send('ya29', message)).toStrictEqual({
		status: 200,
		body: { name: 'sent' },
	})
	const signal: unknown = expect.any(AbortSignal)
	expect(fetched).toHaveBeenCalledWith(
		`https://fcm.googleapis.com/v1/projects/${signer.projectId}/messages:send`,
		{
			method: 'POST',
			headers: {
				authorization: 'Bearer ya29',
				'content-type': 'application/json',
			},
			body: message,
			redirect: 'error',
			signal,
		},
	)
})

it('gives no token for an answer that holds none, as a proxy’s page', async () => {
	answering(new Response('<html>', { status: 502 }))
	await expect(googleOf(account()).token()).rejects.toThrow(
		'Google gave no access token: 502.',
	)
})

it('gives up on a request to Google after ten seconds', async () => {
	const limited = vi.spyOn(AbortSignal, 'timeout')
	const google = googleOf(account())
	const fetched = answering(
		Response.json({ access_token: 'ya29', expires_in: 3599 }),
		Response.json({ name: 'sent' }),
	)
	await google.send(await google.token(), '{}')
	expect(limited.mock.calls).toStrictEqual([[10_000], [10_000]])
	expect(fetched.mock.calls.map(([, init]) => init?.signal)).toStrictEqual(
		limited.mock.results.map(({ value }): unknown => value),
	)
})
