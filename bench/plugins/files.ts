// files (D-152): an upload to `memoryFiles()`, a create that attaches it, and
// a user's list of rows each with a private file, whose URL each read signs;
// beside the same rows holding a JSON value. A second suite signs the URLs as
// `s3()` does, locally, and stores in memory: no network.
import { randomUUID } from 'node:crypto'
import type { FileStorage } from '@ultimabase/files'
import { file, files, filesPlugin, memoryFiles, s3 } from '@ultimabase/files'
import { httpPlugin } from '@ultimabase/http'
import type { Adapter, Logger } from 'ultimabase'
import { allow, defineApp, defineModel } from 'ultimabase'
import { asUser } from '../../packages/testing/src/as-user.ts'
import type { Case, Setup, Suite } from './shared.ts'
import { M } from './shared.ts'

const user = asUser({ id: '00000000-0000-4000-8000-000000000000' })
const U = { as: user }

/** A 1×1 PNG. */
const png = Uint8Array.from(
	atob(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
	),
	(char) => char.charCodeAt(0),
)

const access = { read: allow.public, create: allow.public }
const Doc = defineModel({
	name: 'Doc',
	fields: (f) => ({
		title: f.string(),
		image: file({ optional: true, accept: ['image/*'] }),
	}),
}).with({ access })

const Plain = defineModel({
	name: 'Doc',
	fields: (f) => ({ title: f.string(), image: f.json({ optional: true }) }),
}).with({ access })

const names = {
	create: 'create, a file field set to an uploaded file',
	list: 'findMany, 25 rows each with a file, as a user',
} as const

const uploaded = async (): Promise<string> =>
	(await files.upload(png, { for: 'Doc.image', name: 'a.png', as: user })).id

const appOn =
	(storage: () => FileStorage) => (database: Adapter, logger: Logger) =>
		defineApp({
			database,
			plugins: [httpPlugin({ port: 0 }), filesPlugin({ storage: storage() })],
			models: [Doc],
			logger,
		})

async function listed(): Promise<Case> {
	for (let index = 0; index < 25; index += 1) {
		const image = await uploaded()
		await Doc.create({ data: { title: `doc ${index}`, image } }, M)
	}
	return {
		name: names.list,
		run: async () => Doc.findMany({ take: 25 }, U),
	}
}

/** What a stored file's value holds, as JSON. */
const value = () => ({
	id: randomUUID(),
	key: `private/${randomUUID()}`,
	name: 'a.png',
	type: 'image/png',
	size: png.length,
	inline: {},
})

const plain: Setup = {
	app: (database, logger) => defineApp({ database, models: [Plain], logger }),
	cases: async () => {
		const data = Array.from({ length: 25 }, (_, index) => ({
			title: `doc ${index}`,
			image: value(),
		}))
		await Plain.createMany({ data }, M)
		return [
			{
				name: names.create,
				run: async () =>
					Plain.create({ data: { title: 'a', image: value() } }, U),
			},
			{
				name: names.list,
				run: async () => Plain.findMany({ take: 25 }, U),
			},
		]
	},
}

export const filesSuite: Suite = {
	plugin: 'files',
	with: {
		app: appOn(() => memoryFiles()),
		cases: async () => {
			const list = await listed()
			return [
				{
					name: 'files.upload, a 1×1 PNG, as a user',
					run: async () => uploaded(),
				},
				{
					name: names.create,
					prepare: uploaded,
					run: async (image) => Doc.create({ data: { title: 'a', image } }, U),
				},
				list,
			]
		},
	},
	without: plain,
}

/** `memoryFiles()`, but each URL presigned as `s3()` presigns it. */
function s3Urls(): FileStorage {
	const memory = memoryFiles()
	const signer = s3({
		bucket: 'bench',
		region: 'us-east-1',
		endpoint: 'https://s3.invalid',
		accessKeyId: 'bench',
		secretAccessKey: 'bench',
	})
	return {
		start: (server) => {
			memory.start(server)
			signer.start(server)
		},
		put: async (key, body, options) => memory.put(key, body, options),
		get: async (key) => memory.get(key),
		copy: async (from, to) => memory.copy(from, to),
		delete: async (key) => memory.delete(key),
		keys: async () => memory.keys(),
		url: (key) => signer.url(key),
	}
}

export const s3UrlsSuite: Suite = {
	plugin: 'files, s3() URLs',
	with: {
		app: appOn(s3Urls),
		cases: async () => [await listed()],
	},
	without: plain,
}
