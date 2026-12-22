// AWS Signature Version 4, query presigning (D-152): on `node:crypto`, which
// is synchronous, so a read signs its URLs while it decodes. The payload is
// unsigned, as presigned URLs are.
import type { KeyObject } from 'node:crypto'
import { createHmac, createSecretKey, hash } from 'node:crypto'

export interface Signer {
	readonly region: string
	readonly accessKeyId: string
	readonly secretAccessKey: string
}

export interface Presigned {
	readonly method: string
	readonly url: URL
	/** The headers the request sends and signs, `host` added. */
	readonly headers: { readonly [name: string]: string }
	/** In seconds. */
	readonly expires: number
}

/** RFC 3986, as SigV4 encodes: everything but `A-Za-z0-9-_.~`. */
const encoded = (value: string): string =>
	encodeURIComponent(value).replaceAll(
		/[!'()*]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
	)

const hmac = (key: string | Buffer, value: string): Buffer =>
	createHmac('sha256', key).update(value).digest()

/** Each signer's key of its last day: four HMACs, half a signature (D-351). */
const keys = new WeakMap<
	Signer,
	{ readonly day: string; readonly key: KeyObject }
>()

/** The signing key of `day`, derived once a day per signer. */
export function keyOf(signer: Signer, day: string): KeyObject {
	const last = keys.get(signer)
	if (last?.day === day) return last.key
	// A Buffer is imported again at each HMAC; a KeyObject once.
	const key = createSecretKey(
		['s3', 'aws4_request'].reduce(
			hmac,
			hmac(hmac(`AWS4${signer.secretAccessKey}`, day), signer.region),
		),
	)
	keys.set(signer, { day, key })
	return key
}

/** `20130524T000000Z`. */
const stampOf = (now: Date): string =>
	now
		.toISOString()
		.replaceAll(/[-:]/g, '')
		.replace(/\.\d{3}/, '')

/** The URL that runs the request until `expires` seconds after `at`. */
export const presign = (
	signer: Signer,
	request: Presigned,
	at: Date = new Date(),
): string => presigner(signer, request, at)(request.url.pathname)

/** `presign` for any path of the request's host, the rest computed once. */
export function presigner(
	signer: Signer,
	request: Presigned,
	at: Date,
): (pathname: string) => string {
	const { method, url, expires } = request
	const stamp = stampOf(at)
	const day = stamp.slice(0, 8)
	const scope = `${day}/${signer.region}/s3/aws4_request`
	const headers = new Map(
		Object.entries({ ...request.headers, host: url.host }).map(
			([name, value]) => [name.toLowerCase(), value.trim()],
		),
	)
	const names = [...headers.keys()].toSorted()
	const signed = names.join(';')
	const query = new URLSearchParams(url.search)
	query.set('X-Amz-Algorithm', 'AWS4-HMAC-SHA256')
	query.set('X-Amz-Credential', `${signer.accessKeyId}/${scope}`)
	query.set('X-Amz-Date', stamp)
	query.set('X-Amz-Expires', String(expires))
	query.set('X-Amz-SignedHeaders', signed)
	const canonicalQuery = [...query]
		.map(([key, value]) => [encoded(key), encoded(value)])
		.toSorted(([a = ''], [b = '']) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([key, value]) => `${key}=${value}`)
		.join('&')
	const rest = [
		canonicalQuery,
		names.map((name) => `${name}:${headers.get(name)}\n`).join(''),
		signed,
		'UNSIGNED-PAYLOAD',
	].join('\n')
	const toSign = `AWS4-HMAC-SHA256\n${stamp}\n${scope}\n`
	const { origin } = url
	return (pathname) => {
		const path = pathname
			.split('/')
			.map((part) => encoded(decodeURIComponent(part)))
			.join('/')
		const digest = hash('sha256', `${method}\n${path}\n${rest}`)
		const signature = createHmac('sha256', keyOf(signer, day))
			.update(toSign + digest)
			.digest('hex')
		return `${origin}${path}?${canonicalQuery}&X-Amz-Signature=${signature}`
	}
}
