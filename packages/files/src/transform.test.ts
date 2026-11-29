// A file field's `transform` (D-420): the file stored instead of the one
// sent, after the rules that see the original, before the inline values and
// variants that see it; its type detected again.
import type { Identity } from 'ultimabase'
import { afterEach, describe, expect, it } from 'vitest'
import { files } from './index.ts'
import { FilesBlob } from './model.ts'
import { alice, M, pdf, png, rendered, started } from './test/app.ts'

type Started = Awaited<ReturnType<typeof started>>
let running: Started | undefined

afterEach(async () => {
	await running?.app.stop()
	running = undefined
})

async function start(): Promise<Started> {
	running = await started()
	return running
}

const scanned = async (body: Uint8Array, name = 'scan.pdf') =>
	files.upload(body, { for: 'Scan.page', name, as: alice })

const mistaken = async (name: string) =>
	files.upload(png, { for: 'Scan.mistaken', name, as: alice })

const blobOf = async (id: string) => {
	const blob = await FilesBlob.findUnique({ where: { id } }, M)
	if (blob === null) throw new Error(`No blob ${id}.`)
	return blob
}

describe('a file field with a transform', () => {
	it('stores the file it makes, which its values and variants read', async () => {
		const { storage } = await start()
		// 48 bytes sent, under the maxSize of 70; 100 stored.
		const { id } = await scanned(pdf)
		const blob = await blobOf(id)
		expect(blob).toMatchObject({
			name: 'scan.png',
			type: 'image/png',
			size: rendered.length,
			inline: { made: 'image/png scan.png' },
		})
		expect(storage.objects.get(blob.key)).toMatchObject({
			body: rendered,
			type: 'image/png',
			attachment: false,
		})
		const [thumb] = await FilesBlob.findMany({ where: { variantOf: id } }, M)
		const body = storage.objects.get(thumb?.key ?? '')?.body
		expect(body).toStrictEqual(rendered.slice(0, 16))
	})

	it('checks the file sent: its size and its type', async () => {
		await start()
		const large = Uint8Array.from([...pdf, ...new Uint8Array(30)])
		await expect(scanned(large)).rejects.toMatchObject({
			code: 'PAYLOAD_TOO_LARGE',
		})
		// The check refuses a PNG: the file it saw above was the PDF.
		await expect(scanned(png, 'a.png')).rejects.toMatchObject({
			code: 'NOT_A_SCAN',
		})
	})

	it("answers with the transform's refusal, and stores nothing", async () => {
		const { storage } = await start()
		const broken = new TextEncoder().encode('broken')
		await expect(
			scanned(Uint8Array.from([...pdf, ...broken])),
		).rejects.toMatchObject({
			code: 'UNREADABLE_SCAN',
			message: 'The scan is unreadable.',
		})
		expect(await FilesBlob.findMany({}, M)).toStrictEqual([])
		expect(storage.objects.size).toBe(0)
	})

	it('reads the whole body of a field with a transform only', async () => {
		const { storage } = await start()
		// A CSV, a download, stored as a PNG, shown; streamed when sent.
		const csv = new Blob(['a,b\n1,2\n'], { type: 'text/csv' })
		const upload = { for: 'Scan.mistaken', name: 'renamed', as: alice }
		const { id } = await files.upload(csv, upload)
		const blob = await blobOf(id)
		expect(blob).toMatchObject({ name: 'b.png', size: rendered.length })
		expect(storage.objects.get(blob.key)).toMatchObject({
			body: rendered,
			attachment: false,
		})
	})

	it.each([
		[
			'mislabeled',
			"Scan.mistaken's transform gave image/webp, whose bytes are image/png.",
		],
		[
			'refused',
			"Scan.mistaken's transform gave a file it refuses: application/pdf is not accepted.",
		],
		['unnamed', "Scan.mistaken's transform gave no { body, type, name }."],
		['other', 'No transform.'],
	])(
		'is the application’s error when the transform goes wrong: %s',
		async (name, message) => {
			const { storage } = await start()
			const failed = mistaken(name)
			await expect(failed).rejects.toThrow(message)
			await expect(failed).rejects.not.toHaveProperty('code')
			expect(storage.objects.size).toBe(0)
		},
	)

	it('runs on a copy to its field', async () => {
		const { storage } = await start()
		const upload = { for: 'Post.doc', name: 'doc.pdf', as: alice }
		const source = await files.upload(pdf, upload)
		const as: Identity = alice
		const { id } = await files.copy(source.id, { for: 'Scan.page', as })
		const blob = await blobOf(id)
		expect(blob).toMatchObject({ name: 'doc.png', type: 'image/png' })
		expect(storage.objects.get(blob.key)?.body).toStrictEqual(rendered)
	})
})
