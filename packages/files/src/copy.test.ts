// `files.copy` (D-416): a new file for a field from a file the caller reads,
// copied by the storage to a field that reads no body, run through the
// field's chain otherwise, and pending until a row takes it.
import type { Identity } from 'ultimabase'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { files } from './index.ts'
import { FilesBlob } from './model.ts'
import type { MemoryFiles } from './memory.ts'
import {
	alice,
	bob,
	M,
	pdf,
	png,
	Post,
	Report,
	started,
	text,
} from './test/app.ts'

type Started = Awaited<ReturnType<typeof started>>
let running: Started | undefined

afterEach(async () => {
	vi.restoreAllMocks()
	await running?.app.stop()
	running = undefined
})

async function start(): Promise<Started> {
	running = await started()
	return running
}

/** A post by Alice, which anyone reads, holding `cover` as its cover. */
async function posted(cover: Uint8Array = png): Promise<string> {
	const upload = { for: 'Post.cover', name: 'a.png', as: alice }
	const { id } = await files.upload(cover, upload)
	const data = { title: 'a', cover: id, attachments: [] }
	await Post.create({ data }, { as: alice })
	return id
}

/** A file uploaded as Alice for a list of attachments, not attached. */
async function attachment(body: Uint8Array): Promise<string> {
	const upload = { for: 'Post.attachments', name: 'a.bin', as: alice }
	return (await files.upload(body, upload)).id
}

const blobOf = async (id: string) => {
	const blob = await FilesBlob.findUnique({ where: { id } }, M)
	if (blob === null) throw new Error(`No blob ${id}.`)
	return blob
}

const copied = async (id: string, as: Identity) =>
	files.copy(id, { for: 'Post.attachments', as })

const objectOf = async (storage: MemoryFiles, id: string) =>
	storage.objects.get((await blobOf(id)).key)

describe('files.copy', () => {
	it('copies within the storage to a field that reads no body', async () => {
		const { storage } = await start()
		const source = await posted()
		const get = vi.spyOn(storage, 'get')
		const { id } = await files.copy(source, {
			for: 'Post.attachments',
			as: bob,
		})
		expect(id).not.toBe(source)
		expect(get).not.toHaveBeenCalled()
		expect(await objectOf(storage, id)).toStrictEqual(
			await objectOf(storage, source),
		)
		const blob = await blobOf(id)
		// A public file copied to a private field is private.
		expect(blob.key).toMatch(/^private\//u)
		expect(blob.deleteAfter).toBeInstanceOf(Date)
		expect(blob).toMatchObject({
			name: 'a.png',
			type: 'image/png',
			size: png.length,
			field: 'Post.attachments',
			uploadedBy: 'bob',
			state: 'pending',
			inline: null,
		})
		const data = { title: 'b', attachments: [id] }
		const post = await Post.create({ data }, { as: bob })
		expect(post.attachments.map((file) => file.id)).toStrictEqual([id])
	})

	it('runs the chain of a field that reads the body: its values made again', async () => {
		const { storage } = await start()
		const source = await attachment(png)
		const { id } = await files.copy(source, { for: 'Post.cover', as: alice })
		const blob = await blobOf(id)
		expect(blob.key).toMatch(/^public\//u)
		expect(blob.inline).toStrictEqual({ first: png[0], named: 'a.bin' })
		const where = { variantOf: id }
		const [thumb] = await FilesBlob.findMany({ where }, M)
		expect(thumb?.name).toBe('thumb')
		expect(storage.objects.get(thumb?.key ?? '')?.body).toStrictEqual(
			png.slice(0, 16),
		)
	})

	it('copies a pending file uploaded anonymously, as anyone may attach it', async () => {
		running = await started({ access: { upload: () => true } })
		const anonymous = { kind: 'anonymous' } as const
		const upload = { for: 'Post.attachments', name: 'a.png', as: anonymous }
		const { id } = await files.upload(png, upload)
		expect((await copied(id, bob)).id).toBeTypeOf('string')
	})

	it('cancels the body it reads only the first bytes of', async () => {
		const { storage } = await start()
		const upload = { for: 'Post.doc', name: 'a.pdf', as: alice }
		const { id } = await files.upload(pdf, upload)
		let cancelled = false
		const body = new ReadableStream<Uint8Array>({
			start: (controller) => {
				controller.enqueue(pdf)
				controller.enqueue(new Uint8Array(5000))
			},
			cancel: () => {
				cancelled = true
			},
		})
		vi.spyOn(storage, 'get').mockResolvedValueOnce(body)
		await files.copy(id, { for: 'Post.doc', as: alice })
		expect(cancelled).toBe(true)
	})

	it('keeps the type the file was sent with, which its bytes do not tell', async () => {
		await start()
		const sent = new Blob([text], { type: 'text/csv' })
		const upload = { for: 'Post.doc', name: 'renamed', as: alice }
		const { id } = await files.upload(sent, upload)
		// A field that reads the body, and accepts text/csv by its type only.
		const copy = await files.copy(id, { for: 'Scan.mistaken', as: alice })
		expect((await blobOf(copy.id)).type).toBe('image/png')
	})

	it("refuses a type the field's accept refuses, by the file's first bytes", async () => {
		await start()
		const csv = await attachment(text)
		await expect(
			files.copy(csv, { for: 'Post.doc', as: alice }),
		).rejects.toMatchObject({
			code: 'UNSUPPORTED_MEDIA_TYPE',
			message: 'application/octet-stream is not accepted.',
		})
		const doc = await attachment(pdf)
		const { id } = await files.copy(doc, { for: 'Post.doc', as: alice })
		expect((await blobOf(id)).type).toBe('application/pdf')
	})

	it("refuses a file over the field's maxSize before reading it", async () => {
		const { storage } = await start()
		const large = Uint8Array.from([...png, ...new Uint8Array(1024)])
		const source = await posted(large)
		const get = vi.spyOn(storage, 'get')
		await expect(
			files.copy(source, { for: 'Post.attachments', as: alice }),
		).rejects.toMatchObject({
			code: 'PAYLOAD_TOO_LARGE',
			message: 'The file is over 1024 bytes.',
		})
		expect(get).not.toHaveBeenCalled()
	})

	it("answers with the field's check, by the caller who copies", async () => {
		const { storage } = await start()
		const moving = Uint8Array.from([
			...png,
			...new TextEncoder().encode('acTL'),
		])
		const source = await posted(moving)
		const objects = storage.objects.size
		await expect(
			files.copy(source, { for: 'Avatar.image', as: bob }),
		).rejects.toMatchObject({ code: 'ANIMATED_IMAGE' })
		expect(storage.objects.size).toBe(objects)
		const paid = await files.copy(source, { for: 'Avatar.image', as: alice })
		expect((await blobOf(paid.id)).uploadedBy).toBe('alice')
	})

	it('copies only a file the caller reads', async () => {
		await start()
		const picture = await files.upload(png, {
			for: 'Report.picture',
			name: 'p.png',
			as: alice,
		})
		const note = await files.upload(png, {
			for: 'Report.note',
			name: 'n.png',
			as: alice,
		})
		const data = { author: 'alice', picture: picture.id, note: note.id }
		await Report.create({ data }, M)
		const pending = await attachment(png)
		const expired = await attachment(png)
		const past = { deleteAfter: new Date(Date.now() - 1000) }
		await FilesBlob.update({ where: { id: expired }, data: past }, M)
		const cover = await posted()
		const [variant] = await FilesBlob.findMany(
			{ where: { variantOf: cover } },
			M,
		)
		if (variant === undefined) throw new Error('No variant.')
		const unknown = '00000000-0000-4000-8000-000000000000'
		const carol: Identity = { kind: 'user', user: { id: 'carol' } }
		// Another author's report, one a rule refuses with its own error, a
		// field only Master reads, another caller's pending upload, an expired
		// one, a variant and an unknown id: each as a missing file.
		for (const [id, as] of [
			[picture.id, carol],
			[picture.id, bob],
			[note.id, alice],
			[pending, bob],
			[expired, alice],
			[variant.id, M.as],
			[unknown, M.as],
		] as const) {
			await expect(copied(id, as)).rejects.toMatchObject({
				code: 'NOT_FOUND',
				message: `No file ${id} to copy.`,
			})
		}
		for (const [id, as] of [
			[picture.id, alice],
			[pending, alice],
			[note.id, M.as],
		] as const) {
			expect((await copied(id, as)).id).toBeTypeOf('string')
		}
		await expect(
			copied(picture.id, { kind: 'anonymous' }),
		).rejects.toMatchObject({ code: 'ACCESS_DENIED' })
	})

	it('answers a source purged while it copies as a missing file', async () => {
		const { storage } = await start()
		const copy = storage.copy.bind(storage)
		const get = storage.get.bind(storage)
		/** What the sweep of another process does: it releases the file,
		 * deletes its object, then its row once `done`. */
		const purged = async (id: string, done: boolean) => {
			const where = { id }
			const blob = await blobOf(id)
			await FilesBlob.update({ where, data: { state: 'released' } }, M)
			await storage.delete(blob.key)
			if (done) await FilesBlob.delete({ where }, M)
		}
		const missing = { code: 'NOT_FOUND' }
		// To a field that reads no body, the storage copies it, its row gone.
		const unread = await posted()
		vi.spyOn(storage, 'copy').mockImplementationOnce(async (from, to) => {
			await purged(unread, true)
			return copy(from, to)
		})
		await expect(copied(unread, alice)).rejects.toMatchObject(missing)
		// To one that reads it, the body is read, its row still released.
		const read = await posted()
		vi.spyOn(storage, 'get').mockImplementationOnce(async (key) => {
			await purged(read, false)
			return get(key)
		})
		const cover = { for: 'Post.cover', as: alice }
		await expect(files.copy(read, cover)).rejects.toMatchObject(missing)
	})

	it('deletes its row when the storage fails to copy', async () => {
		const { storage } = await start()
		const source = await posted()
		vi.spyOn(storage, 'copy').mockRejectedValueOnce(new Error('Down.'))
		const before = await FilesBlob.count({}, M)
		await expect(
			files.copy(source, { for: 'Post.attachments', as: alice }),
		).rejects.toThrow('Down.')
		expect(await FilesBlob.count({}, M)).toBe(before)
	})
})
