import { afterEach, describe, expect, it, vi } from 'vitest'
import { httpPlugin } from '@ultimabase/http'
import type { Adapter, Transaction } from 'ultimabase'
import { allow, defineApp, definePlugin, memory, transaction } from 'ultimabase'
import { files, filesPlugin, memoryFiles } from './index.ts'
import { purged, sweep } from './lifecycle.ts'
import { FilesBlob } from './model.ts'
import {
	alice,
	bob,
	logging,
	M,
	pdf,
	png,
	Post,
	started,
	text,
} from './test/app.ts'
import { shown, typeOf } from './media.ts'
import { upload } from './upload.ts'

type Started = Awaited<ReturnType<typeof started>>
let running: Started | undefined

async function start(...args: Parameters<typeof started>): Promise<Started> {
	running = await started(...args)
	return running
}

afterEach(async () => {
	await running?.app.stop()
	running = undefined
})

const blobs = () => FilesBlob.findMany({ orderBy: { name: 'asc' } }, M)
const cover = (name = 'a.png') =>
	files.upload(png, { for: 'Post.cover', name, as: alice })
const attachment = (name: string, as = alice) =>
	files.upload(text, { for: 'Post.attachments', name, as })
const csv = (size: number) =>
	files.upload(
		new Blob([new Uint8Array(size).fill(97)], { type: 'text/csv' }),
		{
			for: 'Post.doc',
			name: 'a.csv',
			as: alice,
		},
	)

describe('an upload', () => {
	it('stores the file and its variants, pending, with its inline values', async () => {
		const { storage } = await start()
		const { id } = await cover()
		const rows = await blobs()
		expect(
			rows.map(({ name, state, uploadedBy }) => [name, state, uploadedBy]),
		).toStrictEqual([
			['a.png', 'pending', 'alice'],
			['thumb', 'pending', 'alice'],
		])
		expect(rows[0]).toMatchObject({
			id,
			type: 'image/png',
			size: png.length,
			inline: { first: 0x89, named: 'a.png' },
		})
		expect(rows[1]).toMatchObject({
			variantOf: id,
			type: 'image/webp',
			size: 16,
		})
		expect(
			[...storage.objects.keys()].every((key) => key.startsWith('public/')),
		).toBe(true)
		// A variant whose bytes are not its type's is served as a download.
		expect(storage.objects.get(rows[1]?.key ?? '')?.attachment).toBe(true)
		expect(storage.objects.get(rows[0]?.key ?? '')?.attachment).toBe(false)
	})

	it('takes a Blob, its type declared', async () => {
		const { storage } = await start()
		const body = new Blob([text], { type: 'text/csv; charset=utf-8' })
		const { id } = await files.upload(body, {
			for: 'Post.doc',
			name: 'a.csv',
			as: alice,
		})
		const [row] = await blobs()
		expect(row).toMatchObject({ id, type: 'text/csv', size: text.length })
		expect(row?.key.startsWith('private/')).toBe(true)
		expect(storage.objects.get(row?.key ?? '')?.attachment).toBe(true)
	})

	it('stores a declared type that is no media type as bytes (D-351)', async () => {
		await start()
		for (const type of [
			'text/plain\u0000',
			'text/plain/x',
			'text',
			'/plain',
			'text /plain',
			`text/${'x'.repeat(128)}`,
			`${'x'.repeat(128)}/plain`,
			'text/<b>',
			'.x/plain',
			'text/-x',
		]) {
			await files.upload(new Blob([text], { type }), {
				for: 'Post.attachments',
				name: 'a.bin',
				as: alice,
			})
		}
		const long = `x/${'y'.repeat(127)}`
		for (const type of [long, 'Application/VND.A+json; q=1']) {
			await files.upload(new Blob([text], { type }), {
				for: 'Post.attachments',
				name: 'b.bin',
				as: alice,
			})
		}
		const types = (await blobs()).map(({ type }) => type)
		expect(types.toSorted()).toStrictEqual([
			...Array.from({ length: 10 }, () => 'application/octet-stream'),
			'application/vnd.a+json',
			long,
		])
		// Accept never matches one.
		await expect(
			files.upload(new Blob([text], { type: 'text/' }), {
				for: 'Post.doc',
				name: 'a.txt',
				as: alice,
			}),
		).rejects.toThrow('An undetected type is not accepted.')
	})

	it('streams a body without inline values or variants, its first bytes read once', async () => {
		const { storage } = await start()
		const bytes = new Uint8Array(10_000)
		bytes.set(pdf)
		let sent = 0
		const body = new ReadableStream<Uint8Array>({
			pull: (controller) => {
				if (sent === bytes.length) return controller.close()
				controller.enqueue(bytes.slice(sent, sent + 1000))
				sent += 1000
			},
		})
		await upload(body, bytes.length, {
			for: 'Post.doc',
			name: 'a.pdf',
			as: alice,
		})
		const [object] = [...storage.objects.values()]
		expect(object?.type).toBe('application/pdf')
		expect(object?.body).toStrictEqual(bytes)
	})

	it('stores a short streamed body whole', async () => {
		const { storage } = await start()
		await upload(new Blob([pdf]).stream(), pdf.length, {
			for: 'Post.doc',
			name: 'a.pdf',
			as: alice,
		})
		expect([...storage.objects.values()][0]?.body).toStrictEqual(pdf)
	})

	it('refuses a caller access.upload refuses', async () => {
		await start()
		await expect(
			files.upload(png, { for: 'Post.cover', name: 'a.png' }),
		).rejects.toMatchObject({ code: 'ACCESS_DENIED' })
		expect(await blobs()).toStrictEqual([])
	})

	it('refuses before it reads a byte or names a field (D-351)', async () => {
		const { warnings } = await start()
		let pulled = 0
		const body = new ReadableStream<Uint8Array>(
			{
				pull: () => {
					pulled += 1
					throw new Error('Read.')
				},
			},
			{ highWaterMark: 0 },
		)
		const refused = { code: 'ACCESS_DENIED', message: 'The upload is refused.' }
		for (const target of ['Post.cover', 'Post.nothing']) {
			await expect(
				upload(body, 1 << 20, { for: target, name: 'a.png' }),
			).rejects.toMatchObject(refused)
		}
		expect(pulled).toBe(0)
		expect(warnings).toStrictEqual([{ callerId: null }, { callerId: null }])
	})

	it('gives access.upload the caller its plugins complete (D-351)', async () => {
		const badging = definePlugin({
			name: 'badging',
			manifest: {
				name: 'badging',
				version: '1.0.0',
				peerDependencies: { ultimabase: '*' },
			},
			caller: ({ user }) => ({ badged: user.id === 'alice' }),
		})
		const warnings: unknown[] = []
		const app = defineApp({
			database: memory(),
			plugins: [
				httpPlugin({ port: 0 }),
				badging.plugin(),
				filesPlugin({
					storage: memoryFiles(),
					access: {
						upload: ({ caller }) =>
							'badged' in caller && caller.badged === true,
					},
				}),
			],
			models: [Post],
			logger: logging(warnings),
		})
		await app.start()
		try {
			await files.upload(text, {
				for: 'Post.attachments',
				name: 'a',
				as: alice,
			})
			await expect(
				files.upload(text, { for: 'Post.attachments', name: 'b', as: bob }),
			).rejects.toMatchObject({ code: 'ACCESS_DENIED' })
			expect(warnings).toStrictEqual([{ callerId: 'bob' }])
		} finally {
			await app.stop()
		}
	})

	it('lets Master upload, and anyone with allow.public', async () => {
		await start({ access: { upload: allow.public } })
		await files.upload(png, { for: 'Post.cover', name: 'm.png', as: M.as })
		await files.upload(png, { for: 'Post.cover', name: 'p.png' })
		const rows = await blobs()
		expect(
			rows
				.filter(({ variantOf }) => variantOf === null)
				.map(({ uploadedBy }) => uploadedBy),
		).toStrictEqual(['master', null])
	})

	it("limits a field that sets no maxSize by the plugin's, a default and not a ceiling", async () => {
		await start({ maxSize: 100 })
		expect((await csv(100)).id).toBeTypeOf('string')
		await expect(csv(101)).rejects.toMatchObject({
			code: 'PAYLOAD_TOO_LARGE',
			message: 'The file is over 100 bytes.',
		})
		// Post.attachments sets 1024 bytes, over the plugin's 100.
		const large = new Uint8Array(1024).fill(97)
		const { id } = await files.upload(large, {
			for: 'Post.attachments',
			name: 'b',
			as: alice,
		})
		expect(id).toBeTypeOf('string')
	})

	it('refuses a plugin maxSize that is not a number of bytes', async () => {
		for (const maxSize of [0, 1.5]) {
			await expect(start({ maxSize })).rejects.toThrow(
				'filesPlugin’s maxSize is a number of bytes.',
			)
		}
	})

	it('refuses an unknown field, an empty name, a large file and a wrong size', async () => {
		await start()
		await expect(
			files.upload(png, { for: 'Post.title', name: 'a', as: alice }),
		).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
		await expect(
			files.upload(png, { for: 'Nope', name: 'a', as: alice }),
		).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
		await expect(
			files.upload(png, { for: 'Post.cover', name: '', as: alice }),
		).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
		await expect(
			files.upload(new Uint8Array(2000), {
				for: 'Post.attachments',
				name: 'big',
				as: alice,
			}),
		).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' })
		await expect(
			upload(png, png.length + 1, {
				for: 'Post.cover',
				name: 'a.png',
				as: alice,
			}),
		).rejects.toMatchObject({
			code: 'VALIDATION_FAILED',
		})
		expect(await blobs()).toStrictEqual([])
	})

	it('takes a detected type accept matches, or an undetected one accept lists', async () => {
		await start()
		const refused = { code: 'UNSUPPORTED_MEDIA_TYPE' }
		await expect(
			files.upload(pdf, { for: 'Post.cover', name: 'a.pdf', as: alice }),
		).rejects.toMatchObject(refused)
		await expect(
			files.upload(text, { for: 'Post.cover', name: 'a.txt', as: alice }),
		).rejects.toMatchObject(refused)
		const plain = new Blob([text], { type: 'text/plain' })
		await expect(
			files.upload(plain, { for: 'Post.doc', name: 'a.txt', as: alice }),
		).rejects.toMatchObject(refused)
		await files.upload(pdf, { for: 'Post.doc', name: 'a.pdf', as: alice })
		await files.upload(text, {
			for: 'Post.attachments',
			name: 'a.bin',
			as: alice,
		})
		const types = (await blobs()).map(({ type }) => type)
		expect(types).toStrictEqual(['application/octet-stream', 'application/pdf'])
	})

	it('takes an SVG with an XML prolog when accept lists it, as a download (D-482)', async () => {
		const svg = new TextEncoder().encode(
			'<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>',
		)
		const listed = ['image/*', 'image/svg+xml']
		expect(await typeOf(svg, 'image/svg+xml', listed)).toStrictEqual({
			type: 'image/svg+xml',
			attachment: true,
		})
		const refused = { code: 'UNSUPPORTED_MEDIA_TYPE' }
		await expect(
			typeOf(svg, 'image/svg+xml', ['image/*']),
		).rejects.toMatchObject(refused)
		// Its bytes say XML: no other type is believed.
		await expect(
			typeOf(svg, 'text/plain', ['text/plain']),
		).rejects.toMatchObject(refused)
	})

	it('detects a type without its parameters, and a TIFF from its first bytes (D-482)', async () => {
		// The first page of an Ogg stream that holds Opus.
		const opus = new Uint8Array(64)
		opus.set(new TextEncoder().encode('OggS'))
		opus.set(new TextEncoder().encode('OpusHead'), 28)
		expect(await typeOf(opus, undefined, ['audio/ogg'])).toStrictEqual({
			type: 'audio/ogg',
			attachment: false,
		})
		// Its directory is at 1 MB, past the bytes the type is read from.
		const small = new Uint8Array(4100)
		small.set([0x49, 0x49, 0x2a, 0, 0, 0, 0x10, 0])
		const big = new Uint8Array(4100)
		big.set([0x4d, 0x4d, 0, 0x2a, 0, 0x10, 0, 0])
		for (const tiff of [small, big]) {
			expect(await typeOf(tiff, undefined, ['image/tiff'])).toStrictEqual({
				type: 'image/tiff',
				attachment: false,
			})
		}
	})

	it('serves only images, audio, video and PDF inline (D-351)', async () => {
		const { storage } = await start()
		// Detected as application/xml; a browser runs their scripts.
		const svg = new TextEncoder().encode(
			'<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
		)
		const xhtml = new TextEncoder().encode(
			'<?xml version="1.0"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></html>',
		)
		for (const [body, name] of [
			[svg, 'a.svg'],
			[xhtml, 'a.xhtml'],
			[pdf, 'a.pdf'],
		] as const) {
			await files.upload(body, { for: 'Post.attachments', name, as: alice })
		}
		// Its variant's bytes are application/xml too.
		await files.upload(svg, { for: 'Page.markup', name: 'b.svg', as: alice })
		const served = (await blobs()).map(({ key, name, type }) => [
			name,
			type,
			storage.objects.get(key)?.attachment,
		])
		expect(served).toStrictEqual([
			['a.pdf', 'application/pdf', false],
			['a.svg', 'application/xml', true],
			['a.xhtml', 'application/xml', true],
			['b.svg', 'application/xml', true],
			['copy', 'application/xml', true],
		])
		expect(
			['image/png', 'video/mp4', 'image/svg+xml', 'text/html'].map(shown),
		).toStrictEqual([true, true, false, false])
	})

	it('deletes its objects and its rows when a variant fails', async () => {
		const { storage } = await start()
		await expect(
			files.upload(png, { for: 'Failing.image', name: 'a.png', as: alice }),
		).rejects.toThrow('No thumbnail.')
		expect(storage.objects.size).toBe(0)
		expect(await blobs()).toStrictEqual([])
	})

	it('deletes its objects and its rows when one is not stored', async () => {
		const { storage } = await start()
		const put = storage.put.bind(storage)
		// The file's object, then its variant's, refused.
		for (const refused of ['image/png', 'image/webp']) {
			vi.spyOn(storage, 'put').mockImplementation(
				async (key, body, options) => {
					if (options.type === refused) throw new Error('Storage down.')
					await put(key, body, options)
				},
			)
			await expect(cover()).rejects.toThrow('Storage down.')
			expect(storage.objects.size).toBe(0)
			expect(await blobs()).toStrictEqual([])
		}
	})

	it('writes its row, then its variants’ rows at once (D-351)', async () => {
		const touched: string[] = []
		await start({}, watched(touched))
		// The sweep at startup writes, then reads its first page; it ends there.
		await vi.waitFor(() => {
			expect([touched.includes('write'), touched.at(-1)]).toStrictEqual([
				true,
				'find',
			])
		})
		touched.length = 0
		await cover()
		expect(touched.filter((kind) => kind === 'write')).toHaveLength(2)
	})

	it('refuses an inline value that is not JSON of 2 KB, or not its schema', async () => {
		await start()
		await expect(
			files.upload(png, { for: 'Failing.large', name: 'a.png', as: alice }),
		).rejects.toThrow('The inline big is not JSON of 2 KB at most.')
		await expect(
			files.upload(png, { for: 'Failing.typed', name: 'a.png', as: alice }),
		).rejects.toThrow('The inline count does not match its schema.')
		expect(await blobs()).toStrictEqual([])
	})

	// Its objects stay stored: without their rows, no sweep deletes them.
	it('keeps its rows when the transaction around it rolls back', async () => {
		const { storage } = await start()
		await expect(
			transaction(async () => {
				await cover()
				throw new Error('A later step failed.')
			}),
		).rejects.toThrow('A later step failed.')
		const keys = (await blobs()).map(({ key }) => key).toSorted()
		expect(keys).toHaveLength(2)
		expect([...storage.objects.keys()].toSorted()).toStrictEqual(keys)
	})
})

/**
 * `memory()`, recording each read and write that names `FilesBlob`; each
 * such write waits for `held`.
 */
function watched(touched: string[], held?: Promise<unknown>): Adapter {
	const database = memory()
	const note = async (kind: string, given: unknown): Promise<void> => {
		if (!JSON.stringify(given).includes('"FilesBlob"')) return
		touched.push(kind)
		if (kind === 'write') await held
	}
	const watch = (tx: Transaction): Transaction => ({
		find: async (read) => {
			await note('find', read)
			return tx.find(read)
		},
		count: async (read) => tx.count(read),
		aggregate: async (read) => tx.aggregate(read),
		write: async (write) => {
			await note('write', write)
			return tx.write(write)
		},
		commit: async () => tx.commit(),
		rollback: async () => tx.rollback(),
	})
	const find = database.find.bind(database)
	const write = database.write.bind(database)
	const begin = database.begin.bind(database)
	vi.spyOn(database, 'find').mockImplementation(async (read) => {
		await note('find', read)
		return find(read)
	})
	vi.spyOn(database, 'write').mockImplementation(async (given) => {
		await note('write', given)
		return write(given)
	})
	vi.spyOn(database, 'begin').mockImplementation(async (options) =>
		watch(await begin(options)),
	)
	return database
}

describe('a write', () => {
	it('attaches the uploaded file, which reads with its URLs', async () => {
		await start()
		const { id } = await cover()
		const post = await Post.create(
			{ data: { title: 'a', cover: id } },
			{ as: alice },
		)
		expect(post.cover).toMatchObject({
			id,
			name: 'a.png',
			type: 'image/png',
			size: png.length,
			inline: { first: 0x89, named: 'a.png' },
			variants: { thumb: { type: 'image/webp', size: 16 } },
		})
		expect(post.cover?.url).toMatch(/^http:\/\/localhost:\d+\/files\/public\//)
		const rows = await blobs()
		expect(
			rows.map(({ state, attachedTo, deleteAfter }) => [
				state,
				attachedTo,
				deleteAfter,
			]),
		).toStrictEqual([
			['attached', `Post.cover:${post.id}`, null],
			['attached', `Post.cover:${post.id}`, null],
		])
		const [read] = await Post.findMany({}, M)
		expect(read?.cover).toStrictEqual(post.cover)
		expect(read?.attachments).toStrictEqual([])
	})

	it('refuses another caller’s upload, another field’s and an unknown id', async () => {
		await start()
		const { id } = await cover()
		const { id: doc } = await files.upload(pdf, {
			for: 'Post.doc',
			name: 'a.pdf',
			as: alice,
		})
		const invalid = { code: 'VALIDATION_FAILED' }
		await expect(
			Post.create({ data: { title: 'a', cover: id } }, { as: bob }),
		).rejects.toMatchObject(invalid)
		await expect(
			Post.create({ data: { title: 'a', cover: doc } }, { as: alice }),
		).rejects.toMatchObject(invalid)
		await expect(
			Post.create({ data: { title: 'a', cover: 'nope' } }, { as: alice }),
		).rejects.toMatchObject(invalid)
		const thumb = (await blobs()).find(({ name }) => name === 'thumb')
		await expect(
			Post.create({ data: { title: 'a', cover: thumb?.id ?? '' } }, M),
		).rejects.toMatchObject(invalid)
		// Master attaches any.
		await Post.create({ data: { title: 'a', cover: id } }, M)
	})

	it('lets anyone attach a public upload', async () => {
		await start({ access: { upload: allow.public } })
		const { id } = await files.upload(png, { for: 'Post.cover', name: 'a.png' })
		const post = await Post.create(
			{ data: { title: 'a', cover: id } },
			{ as: bob },
		)
		expect(post.cover?.id).toBe(id)
	})

	it('refuses a file attached elsewhere', async () => {
		await start()
		const { id } = await cover()
		await Post.create({ data: { title: 'a', cover: id } }, { as: alice })
		await expect(
			Post.create({ data: { title: 'b', cover: id } }, { as: alice }),
		).rejects.toMatchObject({
			code: 'VALIDATION_FAILED',
		})
	})

	it('refuses an expired file', async () => {
		await start()
		const { id } = await cover()
		await FilesBlob.updateMany(
			{ where: {}, data: { deleteAfter: new Date(Date.now() - 1) } },
			M,
		)
		await expect(
			Post.create({ data: { title: 'a', cover: id } }, { as: alice }),
		).rejects.toMatchObject({
			code: 'VALIDATION_FAILED',
		})
	})

	it('refuses what is not an id', async () => {
		await start()
		const invalid = { code: 'VALIDATION_FAILED' }
		const number = { title: 'a', cover: 3 }
		const operations = {
			title: 'a',
			attachments: { push: ['a'], remove: ['b'] },
		}
		// @ts-expect-error -- a file field is written as an id.
		await expect(Post.create({ data: number }, M)).rejects.toMatchObject(
			invalid,
		)
		await expect(
			// @ts-expect-error -- a list is written as ids, or one operation.
			Post.create({ data: operations }, M),
		).rejects.toMatchObject(invalid)
	})

	it('deletes the replaced file after the commit, and keeps the kept one', async () => {
		const { storage } = await start()
		const { id: first } = await cover('first.png')
		const post = await Post.create(
			{ data: { title: 'a', cover: first } },
			{ as: alice },
		)
		const { id: second } = await cover('second.png')
		await Post.update(
			{ where: { id: post.id }, data: { cover: second } },
			{ as: alice },
		)
		await purged()
		const rows = await blobs()
		expect(rows.map(({ name }) => name)).toStrictEqual(['second.png', 'thumb'])
		expect(storage.objects.size).toBe(2)
		await Post.update(
			{ where: { id: post.id }, data: { title: 'b' } },
			{ as: alice },
		)
		expect(await blobs()).toHaveLength(2)
		await Post.update(
			{ where: { id: post.id }, data: { cover: null } },
			{ as: alice },
		)
		await purged()
		expect(await blobs()).toStrictEqual([])
		expect(storage.objects.size).toBe(0)
	})

	it('gives the hooks the file, so a field derives from it in the same write', async () => {
		await start()
		const { id: first } = await cover('first.png')
		const { id } = await Post.create(
			{ data: { title: 'a', cover: first } },
			{ as: alice },
		)
		const named = async () =>
			(await Post.findUnique({ where: { id } }, M))?.coverName
		expect(await named()).toBe('first.png')
		const { id: second } = await cover('second.png')
		const where = { id }
		await Post.update({ where, data: { cover: second } }, { as: alice })
		expect(await named()).toBe('second.png')
		await Post.update({ where, data: { title: 'b' } }, { as: alice })
		expect(await named()).toBe('second.png')
		await Post.update({ where, data: { cover: null } }, { as: alice })
		expect(await named()).toBeNull()
	})

	it('deletes a deleted row’s files after the commit', async () => {
		const { storage } = await start()
		const { id } = await cover()
		const { id: a } = await attachment('a.csv')
		const post = await Post.create(
			{ data: { title: 'a', cover: id, attachments: [a] } },
			{ as: alice },
		)
		// The hooks read the whole row, whatever the delete selects.
		await Post.delete(
			{ where: { id: post.id }, select: { id: true } },
			{ as: alice },
		)
		await purged()
		expect(await blobs()).toStrictEqual([])
		expect(storage.objects.size).toBe(0)
	})

	it('answers before the storage deletes, a few deletions at a time, which the stop waits for (D-501)', async () => {
		const storage = memoryFiles()
		const touched: string[] = []
		const { app, warnings } = await start({ storage }, watched(touched))
		const posts = await Promise.all(
			['a', 'b', 'c'].map(async (name) => {
				const { id } = await attachment(name)
				const data = { title: name, attachments: [id] }
				return Post.create({ data }, { as: alice })
			}),
		)
		const freed = Promise.withResolvers<undefined>()
		const remove = storage.delete.bind(storage)
		const deleting = vi.spyOn(storage, 'delete')
		deleting.mockImplementation(async (key) => {
			await freed.promise
			await remove(key)
		})
		const [first, ...others] = posts
		await Post.delete({ where: { id: first?.id ?? '' } }, { as: alice })
		await vi.waitFor(() => expect(deleting).toHaveBeenCalledOnce())
		for (const { id } of others) {
			await Post.delete({ where: { id } }, { as: alice })
		}
		// The purge under way is not over: the two others wait for it.
		expect(deleting).toHaveBeenCalledOnce()
		let stopped = false
		const stopping = (async () => {
			await app.stop()
			stopped = true
		})()
		await new Promise((resolve) => setTimeout(resolve, 10))
		expect(stopped).toBe(false)
		touched.length = 0
		freed.resolve(undefined)
		await stopping
		running = undefined
		expect(storage.objects.size).toBe(0)
		// One read for both.
		expect(touched.filter((kind) => kind === 'find')).toHaveLength(1)
		expect(warnings).toStrictEqual([])
	})

	it('reads no blob when a deleted row holds no file (D-351)', async () => {
		const touched: string[] = []
		await start({}, watched(touched))
		const post = await Post.create(
			{ data: { title: 'a', attachments: [] } },
			{ as: alice },
		)
		touched.length = 0
		await Post.delete({ where: { id: post.id } }, { as: alice })
		expect(touched).toStrictEqual([])
	})

	it('reads a file with its variants, then attaches them, in one round trip each', async () => {
		const touched: string[] = []
		await start({}, watched(touched))
		const { id } = await cover()
		touched.length = 0
		await Post.create(
			{ data: { title: 'a', cover: id, attachments: [] } },
			{ as: alice },
		)
		expect(touched).toStrictEqual(['find', 'write'])
		const states = (await blobs()).map(({ state }) => state)
		expect(states).toStrictEqual(['attached', 'attached'])
	})

	it('keeps the files when the write rolls back', async () => {
		const { storage } = await start()
		const { id } = await cover()
		await expect(
			Post.create(
				{ data: { title: 'a', cover: id, attachments: ['nope'] } },
				{ as: alice },
			),
		).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
		expect((await blobs()).map(({ state }) => state)).toStrictEqual([
			'pending',
			'pending',
		])
		expect(storage.objects.size).toBe(2)
	})
})

const ids = (post: {
	readonly attachments: readonly { readonly id: string }[]
}) => post.attachments.map(({ id }) => id)

describe('a list', () => {
	it('takes a new list, push, pushUnique and remove, each file once', async () => {
		const { storage } = await start()
		const [a, b, c] = await Promise.all(
			['a', 'b', 'c'].map((name) => attachment(name)),
		)
		const post = await Post.create(
			{ data: { title: 'a', attachments: [a?.id ?? ''] } },
			{ as: alice },
		)
		const where = { id: post.id }
		const pushed = await Post.update(
			{ where, data: { attachments: { push: [b?.id ?? ''] } } },
			{ as: alice },
		)
		expect(ids(pushed)).toStrictEqual([a?.id, b?.id])
		await expect(
			Post.update(
				{ where, data: { attachments: { push: [a?.id ?? ''] } } },
				{ as: alice },
			),
		).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
		const unique = await Post.update(
			{
				where,
				data: {
					attachments: { pushUnique: [a?.id ?? '', c?.id ?? '', c?.id ?? ''] },
				},
			},
			{ as: alice },
		)
		expect(ids(unique)).toStrictEqual([a?.id, b?.id, c?.id])
		const removed = await Post.update(
			{ where, data: { attachments: { remove: [b?.id ?? ''] } } },
			{ as: alice },
		)
		expect(ids(removed)).toStrictEqual([a?.id, c?.id])
		await purged()
		expect(storage.objects.size).toBe(2)
		const set = await Post.update(
			{ where, data: { attachments: { set: [c?.id ?? ''] } } },
			{ as: alice },
		)
		expect(ids(set)).toStrictEqual([c?.id])
		const reordered = await Post.update(
			{ where, data: { attachments: [c?.id ?? ''] } },
			{ as: alice },
		)
		expect(ids(reordered)).toStrictEqual([c?.id])
		await purged()
		expect((await blobs()).map(({ name }) => name)).toStrictEqual(['c'])
		expect(storage.objects.size).toBe(1)
	})
})

// A released row, which the sweep deletes.
const releasedRow = (at: number) => ({
	key: `private/${String(at).padStart(36, '0')}`,
	name: String(at),
	type: 'text/plain',
	size: 1,
	field: 'Post.doc',
	uploadedBy: null,
	state: 'released',
	deleteAfter: null,
})

describe('the sweep', () => {
	it('deletes the expired pending files, and the released ones a crash left', async () => {
		const { storage } = await start()
		await cover()
		const { id } = await attachment('kept')
		await FilesBlob.updateMany(
			{
				where: { name: { in: ['a.png', 'thumb'] } },
				data: { deleteAfter: new Date(Date.now() - 1) },
			},
			M,
		)
		await sweep()
		expect((await blobs()).map(({ id: kept }) => kept)).toStrictEqual([id])
		expect(storage.objects.size).toBe(1)
	})

	it('runs every ten minutes', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
		try {
			const { storage } = await start()
			await cover()
			const past = new Date(Date.now() - 1)
			await FilesBlob.updateMany({ where: {}, data: { deleteAfter: past } }, M)
			await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
			await vi.waitFor(() => expect(storage.objects.size).toBe(0))
			expect(await blobs()).toStrictEqual([])
		} finally {
			vi.useRealTimers()
		}
	})

	it('holds no start while its write hangs, and ends before the stop', async () => {
		// The sweep at startup waits on its first write.
		const freed = Promise.withResolvers<undefined>()
		const touched: string[] = []
		const { app } = await start({}, watched(touched, freed.promise))
		await vi.waitFor(() => expect(touched).toStrictEqual(['write']))
		let stopped = false
		const stopping = (async () => {
			await app.stop()
			stopped = true
		})()
		await new Promise((resolve) => setTimeout(resolve, 10))
		expect(stopped).toBe(false)
		freed.resolve(undefined)
		await stopping
		// It read its first page before the stop ended.
		expect(touched).toStrictEqual(['write', 'find'])
		running = undefined
	})

	it('runs one sweep at a time', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
		const freed = Promise.withResolvers<undefined>()
		try {
			const storage = memoryFiles()
			const deleting = vi
				.spyOn(storage, 'delete')
				.mockImplementation(async () => freed.promise)
			await start({ storage })
			await FilesBlob.createMany({ data: [releasedRow(0)] }, M)
			await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
			await vi.waitFor(() => expect(deleting).toHaveBeenCalledOnce())
			await vi.advanceTimersByTimeAsync(20 * 60 * 1000)
			expect(deleting).toHaveBeenCalledOnce()
		} finally {
			freed.resolve(undefined)
			vi.useRealTimers()
		}
	})

	it('keeps the rows whose objects it could not delete, and says so', async () => {
		const { storage, warnings } = await start()
		await cover()
		await FilesBlob.updateMany(
			{ where: {}, data: { deleteAfter: new Date(Date.now() - 1) } },
			M,
		)
		const down = vi.spyOn(storage, 'delete')
		down.mockRejectedValue(new Error('Down.'))
		await sweep()
		down.mockRestore()
		expect(await blobs()).toHaveLength(2)
		expect(warnings).toHaveLength(1)
	})

	it('deletes page after page, 16 objects at a time (D-351)', async () => {
		const { storage } = await start()
		await FilesBlob.createMany(
			{ data: Array.from({ length: 1001 }, (_, at) => releasedRow(at)) },
			M,
		)
		let busy = 0
		let most = 0
		const deleted: string[] = []
		vi.spyOn(storage, 'delete').mockImplementation(async (key) => {
			busy += 1
			most = Math.max(most, busy)
			await new Promise((resolve) => setTimeout(resolve, 0))
			deleted.push(key)
			busy -= 1
		})
		await sweep()
		expect(most).toBe(16)
		expect(new Set(deleted).size).toBe(1001)
		expect(await blobs()).toStrictEqual([])
	})

	it('goes past the objects the storage refuses to delete, and stops after 500 of them (D-482)', async () => {
		const { storage, warnings } = await start()
		await FilesBlob.createMany(
			{ data: Array.from({ length: 1001 }, (_, at) => releasedRow(at)) },
			M,
		)
		const locked = await FilesBlob.findMany({ where: {}, take: 300 }, M)
		const keys = new Set(locked.map(({ key }) => key))
		const deleting = vi
			.spyOn(storage, 'delete')
			.mockImplementation(async (key) => {
				if (keys.has(key)) throw new Error('Locked.')
				return Promise.resolve()
			})
		await sweep()
		expect(new Set((await blobs()).map(({ key }) => key))).toStrictEqual(keys)
		// Each one is tried once.
		expect(deleting).toHaveBeenCalledTimes(1001)
		expect(warnings).toHaveLength(1)
		await FilesBlob.createMany(
			{ data: Array.from({ length: 1001 }, (_, at) => releasedRow(at + 2000)) },
			M,
		)
		deleting.mockReset().mockRejectedValue(new Error('Down.'))
		await sweep()
		expect(deleting).toHaveBeenCalledTimes(500)
		expect(await blobs()).toHaveLength(1301)
		expect(warnings).toHaveLength(2)
	})

	it('deletes the rows of the objects it deleted only (D-351)', async () => {
		const { storage, warnings } = await start()
		await cover()
		await FilesBlob.updateMany(
			{ where: {}, data: { deleteAfter: new Date(Date.now() - 1) } },
			M,
		)
		const [, thumb] = await blobs()
		const remove = storage.delete.bind(storage)
		vi.spyOn(storage, 'delete').mockImplementation(async (key) => {
			if (key === thumb?.key) throw new Error('Down.')
			await remove(key)
		})
		await sweep()
		expect((await blobs()).map(({ name }) => name)).toStrictEqual(['thumb'])
		expect(storage.objects.has(thumb?.key ?? '')).toBe(true)
		expect(storage.objects.size).toBe(1)
		expect(warnings).toHaveLength(1)
	})
})

describe('files.check', () => {
	it('reports the objects without a row, and the rows without an object', async () => {
		const { storage } = await start()
		const { id } = await attachment('a')
		await storage.put('private/stray', text, {
			type: 'text/plain',
			size: text.length,
			attachment: true,
		})
		const [row] = await blobs()
		await storage.delete(row?.key ?? '')
		expect(await files.check()).toStrictEqual({
			objects: ['private/stray'],
			rows: [row?.key],
		})
		expect(storage.objects.has('private/stray')).toBe(true)
		await files.check({ delete: true })
		expect(storage.objects.size).toBe(0)
		expect(row?.id).toBe(id)
	})

	it('deletes every object it can, then fails with the first refusal (D-351)', async () => {
		const { storage } = await start()
		const put = (key: string) =>
			storage.put(key, text, {
				type: 'text/plain',
				size: text.length,
				attachment: true,
			})
		await Promise.all(['private/a', 'private/b', 'private/c'].map(put))
		const remove = storage.delete.bind(storage)
		vi.spyOn(storage, 'delete').mockImplementation(async (key) => {
			if (key === 'private/b') throw new Error('Down.')
			await remove(key)
		})
		await expect(files.check({ delete: true })).rejects.toThrow('Down.')
		expect([...storage.objects.keys()]).toStrictEqual(['private/b'])
	})

	it('needs the plugin started', async () => {
		await expect(files.check()).rejects.toThrow('filesPlugin has not started.')
	})
})
