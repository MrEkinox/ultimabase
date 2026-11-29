// The storages (D-152): SigV4 against AWS's own example, `s3()` against a
// fetch that answers as S3 does, and `memoryFiles()`. No test reaches a real
// storage.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memoryFiles } from './memory.ts'
import { s3 } from './s3.ts'
import { keyOf, presign } from './sigv4.ts'

const signer = {
	region: 'us-east-1',
	accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
	secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
}

const options = {
	bucket: 'media',
	region: 'fra1',
	endpoint: 'https://fra1.example.com/',
	accessKeyId: 'key',
	secretAccessKey: 'secret',
}

type Sent = { readonly url: URL; readonly init: RequestInit | undefined }

// An S3 listing page; a token says another follows.
const listing = (keys: readonly string[], token?: string): string =>
	`<ListBucketResult><IsTruncated>${token !== undefined}</IsTruncated>${keys.map((key) => `<Contents><Key>${key}</Key></Contents>`).join('')}${token === undefined ? '' : `<NextContinuationToken>${token}</NextContinuationToken>`}</ListBucketResult>`

describe('SigV4', () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: new Date('2013-05-24T00:00:00Z') })
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	it('presigns a GET as AWS’s documentation does', () => {
		const url = presign(signer, {
			method: 'GET',
			url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
			headers: {},
			expires: 86_400,
		})
		expect(url).toBe(
			'https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
		)
	})

	it('signs each day with that day’s key (D-351)', () => {
		const request = {
			method: 'GET',
			url: new URL('https://s3.example.com/b/a'),
			headers: {},
			expires: 900,
		}
		const kept = { ...signer }
		for (const at of ['2026-11-09T23:59:59Z', '2026-11-10T00:00:00Z']) {
			const date = new Date(at)
			// A fresh signer derives its key anew.
			expect(presign(kept, request, date)).toBe(
				presign({ ...signer }, request, date),
			)
		}
		expect(keyOf(kept, '20261110')).toBe(keyOf(kept, '20261110'))
	})

	it('signs the headers sent and keeps the query', () => {
		const url = new URL(
			presign(signer, {
				method: 'PUT',
				url: new URL("https://s3.example.com/b/it's?list-type=2"),
				headers: { 'Content-Type': ' image/png ' },
				expires: 900,
			}),
		)
		expect(url.pathname).toBe('/b/it%27s')
		expect(url.searchParams.get('list-type')).toBe('2')
		expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe(
			'content-type;host',
		)
	})
})

describe('s3()', () => {
	const sent: Sent[] = []
	let answer = (_sent: Sent): Response => new Response(null)
	beforeEach(() => {
		sent.length = 0
		vi.stubGlobal(
			'fetch',
			async (input: string | URL, init?: RequestInit): Promise<Response> => {
				const request = { url: new URL(input), init }
				sent.push(request)
				return answer(request)
			},
		)
	})
	afterEach(() => {
		vi.unstubAllGlobals()
	})

	it('names the options it lacks when the application starts', () => {
		const storage = s3({ ...options, bucket: undefined, secretAccessKey: '' })
		expect(() => {
			storage.start({ url: 'http://localhost:3000' })
		}).toThrow('s3() needs bucket, secretAccessKey: undefined or empty.')
	})

	it('puts a file path-style, with its type, size, disposition and ACL', async () => {
		answer = () => new Response(null)
		const storage = s3({ ...options, publicAcl: true })
		const body = new Uint8Array([1, 2, 3])
		await storage.put('public/a', body, {
			type: 'image/svg+xml',
			size: 3,
			attachment: true,
		})
		await storage.put('private/b', body, {
			type: 'image/png',
			size: 3,
			attachment: false,
		})
		const [svg, png] = sent
		expect(svg?.url.origin + (svg?.url.pathname ?? '')).toBe(
			'https://fra1.example.com/media/public/a',
		)
		expect(svg?.init).toMatchObject({
			method: 'PUT',
			body,
			duplex: 'half',
			headers: {
				'content-type': 'image/svg+xml',
				'content-length': '3',
				'content-disposition': 'attachment',
				'x-amz-acl': 'public-read',
			},
		})
		expect(svg?.url.searchParams.get('X-Amz-SignedHeaders')).toBe(
			'content-disposition;content-type;host;x-amz-acl',
		)
		expect(png?.init?.headers).toStrictEqual({
			'content-type': 'image/png',
			'content-length': '3',
		})
	})

	it('fails with the storage’s answer', async () => {
		answer = () => new Response('<Error>AccessDenied</Error>', { status: 403 })
		const storage = s3(options)
		await expect(
			storage.put('private/a', new Uint8Array(), {
				type: 'text/plain',
				size: 0,
				attachment: false,
			}),
		).rejects.toThrow(
			's3: PUT private/a failed with 403: <Error>AccessDenied</Error>',
		)
	})

	it('copies within the bucket, a public copy with its own ACL (D-416)', async () => {
		answer = () => new Response('<CopyObjectResult/>')
		const storage = s3({ ...options, publicAcl: true })
		await storage.copy('private/a', 'public/b')
		await storage.copy('public/b', 'private/c')
		const [toPublic, toPrivate] = sent
		expect(toPublic?.url.pathname).toBe('/media/public/b')
		expect(toPublic?.init).toMatchObject({
			method: 'PUT',
			headers: {
				'x-amz-copy-source': '/media/private/a',
				'x-amz-acl': 'public-read',
			},
		})
		expect(toPublic?.url.searchParams.get('X-Amz-SignedHeaders')).toBe(
			'host;x-amz-acl;x-amz-copy-source',
		)
		expect(toPrivate?.init?.headers).toStrictEqual({
			'x-amz-copy-source': '/media/public/b',
		})
		// A copy that fails once begun answers 200 with an error.
		answer = () => new Response('<Error>InternalError</Error>')
		await expect(storage.copy('private/a', 'private/d')).rejects.toThrow(
			's3: COPY private/a failed: <Error>InternalError</Error>',
		)
	})

	it('reads a body, a missing one as none (D-416)', async () => {
		const storage = s3(options)
		answer = () => new Response('hello')
		const body = await storage.get('private/a')
		expect(sent[0]?.init).toBeUndefined()
		expect(await new Response(body).text()).toBe('hello')
		answer = () => new Response(null, { status: 404 })
		expect(await storage.get('private/a')).toBeUndefined()
		answer = () => new Response(null, { status: 500 })
		await expect(storage.get('private/a')).rejects.toThrow(
			's3: GET private/a failed with 500',
		)
	})

	it('deletes a file, a missing one too', async () => {
		answer = () => new Response(null, { status: 404 })
		await s3(options).delete('private/a')
		expect(sent[0]?.init?.method).toBe('DELETE')
		answer = () => new Response(null, { status: 500 })
		await expect(s3(options).delete('private/a')).rejects.toThrow(
			's3: DELETE private/a failed with 500',
		)
	})

	it('lists its own keys only, page after page (D-351)', async () => {
		const [a, b, c] = ['a', 'b', 'c'].map((n) => n.repeat(8).padEnd(36, '-0'))
		answer = ({ url }) => {
			const prefix = url.searchParams.get('prefix')
			const token = url.searchParams.get('continuation-token')
			if (prefix === 'private/') {
				return new Response(listing([`private/${c}`, 'private/notes.txt']))
			}
			// A storage that ignores the prefix lists a foreign key.
			return new Response(
				token === 'n&1'
					? listing([`public/${b}`, 'backups/db.sql'])
					: listing([`public/${a}`], 'n&amp;1'),
			)
		}
		expect(await s3(options).keys()).toStrictEqual([
			`public/${a}`,
			`public/${b}`,
			`private/${c}`,
		])
		expect(sent[0]?.url.searchParams.get('list-type')).toBe('2')
		expect(
			sent
				.map(({ url }) => url.searchParams.get('prefix'))
				.toSorted((x, y) => String(x).localeCompare(String(y))),
		).toStrictEqual(['private/', 'public/', 'public/'])
	})

	it('gives a public file a stable URL, a private one a presigned URL', () => {
		const storage = s3(options)
		expect(storage.url('public/a')).toBe(
			'https://fra1.example.com/media/public/a',
		)
		const cdn = s3({ ...options, publicUrl: 'https://cdn.example.com/' })
		expect(cdn.url('public/a')).toBe('https://cdn.example.com/public/a')
		// Regression (#225): an unset variable is the storage's own URL.
		const unset = s3({ ...options, publicUrl: undefined })
		expect(unset.url('public/a')).toBe(storage.url('public/a'))
		const url = new URL(storage.url('private/a'))
		expect(url.pathname).toBe('/media/private/a')
		expect(url.searchParams.get('X-Amz-Expires')).toBe('1800')
		expect(url.searchParams.get('X-Amz-Credential')).toMatch(
			/^key\/\d{8}\/fra1\/s3\/aws4_request$/,
		)
	})

	// Regression (#97): every read signed anew, so a resent row changed URLs.
	it('gives a private file the same URL for its 15-minute window', () => {
		vi.useFakeTimers({ now: new Date('2026-11-02T10:12:03Z') })
		const storage = s3(options)
		const first = storage.url('private/a')
		const url = new URL(first)
		expect(url.searchParams.get('X-Amz-Date')).toBe('20261102T100000Z')
		expect(url.searchParams.get('X-Amz-Expires')).toBe('1800')
		vi.setSystemTime(new Date('2026-11-02T10:14:59.999Z'))
		expect(storage.url('private/a')).toBe(first)
		vi.setSystemTime(new Date('2026-11-02T10:15:00Z'))
		const next = new URL(storage.url('private/a'))
		expect(next.searchParams.get('X-Amz-Date')).toBe('20261102T101500Z')
		vi.useRealTimers()
	})
})

describe('memoryFiles()', () => {
	it('holds objects, checks their size and lists their keys', async () => {
		const storage = memoryFiles()
		storage.start({ url: 'http://localhost:3000' })
		const body = new Blob(['hello']).stream()
		await storage.put('public/a', body, {
			type: 'text/plain',
			size: 5,
			attachment: true,
		})
		expect(storage.objects.get('public/a')).toStrictEqual({
			body: new TextEncoder().encode('hello'),
			type: 'text/plain',
			attachment: true,
		})
		await expect(
			storage.put('private/b', new Uint8Array(2), {
				type: 'text/plain',
				size: 3,
				attachment: false,
			}),
		).rejects.toThrow('memoryFiles: private/b has 2 bytes, not 3.')
		expect(await storage.keys()).toStrictEqual(['public/a'])
		expect(storage.url('public/a')).toBe('http://localhost:3000/files/public/a')
		await storage.delete('public/a')
		expect(await storage.keys()).toStrictEqual([])
	})

	it('reads and copies an object, a missing one as none (D-416)', async () => {
		const storage = memoryFiles()
		const body = new TextEncoder().encode('hello')
		const stored = { type: 'text/plain', size: 5, attachment: true }
		await storage.put('public/a', body, stored)
		await storage.copy('public/a', 'private/b')
		expect(storage.objects.get('private/b')).toStrictEqual({
			body,
			type: 'text/plain',
			attachment: true,
		})
		expect(await storage.get('private/b')).toStrictEqual(body)
		expect(await storage.get('private/c')).toBeUndefined()
		await expect(storage.copy('private/c', 'private/d')).rejects.toThrow(
			'memoryFiles: private/c is missing.',
		)
		expect(await storage.keys()).toStrictEqual(['public/a', 'private/b'])
	})
})
