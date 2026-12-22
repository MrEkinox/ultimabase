// Files on PostgreSQL (D-152): concurrent writes of one row keep each
// other's files, one file goes to one row only, and a row's files live and
// go with it; a stored copy is rewritten only on the row read (D-366); a
// file field is filtered on its presence (D-404).
import { transaction } from 'ultimabase'
import { afterEach, expect, it, vi } from 'vitest'
import { storedFields } from 'ultimabase/internal'
import { files } from './index.ts'
import { FilesBlob } from './model.ts'
import { alice, M, pdf, png, Post, started, text } from './test/app.ts'
import { database, urls } from './test/postgres.ts'

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
	await stop?.()
	stop = undefined
})

async function start(url: string) {
	const running = await started({}, database(url))
	stop = async () => running.app.stop()
	return running
}

const attachment = (name: string) =>
	files.upload(text, { for: 'Post.attachments', name, as: alice })

const states = async () =>
	(await FilesBlob.findMany({ orderBy: { name: 'asc' } }, M)).map(
		({ name, state }) => `${name} ${state}`,
	)

const titles = async (doc: null | { not: null }) =>
	(await Post.findMany({ where: { doc } }, M)).map(({ title }) => title)

for (const url of urls) {
	const host = new URL(url).host

	it(`keeps both files of two concurrent pushes on ${host}`, async () => {
		await start(url)
		const post = await Post.create(
			{ data: { title: 'a', attachments: [] } },
			{ as: alice },
		)
		const [a, b] = await Promise.all([attachment('a'), attachment('b')])
		await Promise.all(
			[a, b].map(({ id }) =>
				Post.update(
					{ where: { id: post.id }, data: { attachments: { push: id } } },
					{ as: alice },
				),
			),
		)
		const read = await Post.findUnique({ where: { id: post.id } }, M)
		const ids = read?.attachments.map(({ id }) => id).toSorted()
		expect(ids).toStrictEqual([a.id, b.id].toSorted())
		expect(await states()).toStrictEqual(['a attached', 'b attached'])
	})

	it(`attaches one file to one of two concurrent rows on ${host}`, async () => {
		await start(url)
		const { id } = await attachment('a')
		const results = await Promise.allSettled(
			['one', 'two'].map((title) =>
				Post.create({ data: { title, attachments: [id] } }, { as: alice }),
			),
		)
		expect(results.map(({ status }) => status).toSorted()).toStrictEqual([
			'fulfilled',
			'rejected',
		])
		const posts = await Post.findMany({}, M)
		expect(posts.flatMap(({ attachments }) => attachments)).toHaveLength(1)
	})

	it(`stores a row's files, then deletes them with it on ${host}`, async () => {
		const { storage } = await start(url)
		const { id } = await files.upload(png, {
			for: 'Post.cover',
			name: 'a.png',
			as: alice,
		})
		const post = await Post.create(
			{ data: { title: 'a', cover: id, attachments: [] } },
			{ as: alice },
		)
		const read = await Post.findUnique({ where: { id: post.id } }, M)
		expect(read?.cover).toMatchObject({
			id,
			name: 'a.png',
			type: 'image/png',
			inline: { first: png[0], named: 'a.png' },
			variants: { thumb: { type: 'image/webp', size: 16 } },
		})
		expect(storage.objects.size).toBe(2)
		await Post.delete({ where: { id: post.id } }, M)
		await vi.waitFor(async () => {
			expect(storage.objects.size).toBe(0)
			expect(await states()).toStrictEqual([])
		})
	})

	it(`leaves no variant of a file whose row is deleted during its refresh on ${host}`, async () => {
		const { storage } = await start(url)
		const { id } = await files.upload(png, {
			for: 'Post.cover',
			name: 'a.png',
			as: alice,
		})
		const data = { title: 'a', cover: id, attachments: [] }
		const post = await Post.create({ data }, M)
		// As before the field had its variant.
		await FilesBlob.deleteMany({ where: { variantOf: id } }, M)
		await Post.updateMany({ where: {}, data: { cover: id } }, M)
		const deleted = Promise.withResolvers<undefined>()
		const put = Promise.withResolvers<undefined>()
		const store = storage.put.bind(storage)
		vi.spyOn(storage, 'put').mockImplementation(async (...given) => {
			await store(...given)
			put.resolve(undefined)
		})
		const deleting = transaction(async () => {
			await Post.delete({ where: { id: post.id } }, M)
			deleted.resolve(undefined)
			await put.promise
			// Time for the refresh to read the file, still attached for it.
			await new Promise((resolve) => setTimeout(resolve, 50))
		})
		await deleted.promise
		const { failed } = await files.refresh('Post.cover', M)
		await deleting
		expect(failed).toHaveLength(1)
		await vi.waitFor(async () => expect(await states()).toStrictEqual([]))
	})

	it(`filters a file field on its presence on ${host} (D-404)`, async () => {
		await start(url)
		const { id } = await files.upload(pdf, {
			for: 'Post.doc',
			name: 'a.pdf',
			as: alice,
		})
		await Post.create(
			{ data: { title: 'with', doc: id, attachments: [] } },
			{ as: alice },
		)
		await Post.create({ data: { title: 'without', attachments: [] } }, M)
		expect(await titles({ not: null })).toStrictEqual(['with'])
		expect(await titles(null)).toStrictEqual(['without'])
		const { count } = await Post.updateMany(
			{ where: { doc: null }, data: { title: 'none' } },
			M,
		)
		expect(count).toBe(1)
	})

	it(`rewrites a stored copy only on the row read on ${host}`, async () => {
		await start(url)
		const { id } = await attachment('a')
		const post = await Post.create(
			{ data: { title: 'a', attachments: [id] } },
			{ as: alice },
		)
		const [first, second] = await Promise.all(
			[1, 2].map(async () => storedFields('Post', 'attachments', [post.id])),
		)
		const value = first?.get(post.id)?.value
		expect(await first?.get(post.id)?.write(value)).toBe(true)
		await Post.update({ where: { id: post.id }, data: { title: 'b' } }, M)
		expect(await second?.get(post.id)?.write([])).toBe(false)
		const read = await Post.findUnique({ where: { id: post.id } }, M)
		expect(read?.attachments.map((copy) => copy.id)).toStrictEqual([id])
	})
}
