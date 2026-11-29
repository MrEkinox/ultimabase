// files' application for tests (D-152): a post with a public image cover,
// its inline value and its variant, a required document and a list of
// attachments, on `memoryFiles()`.
import { httpPlugin } from '@ultimabase/http'
import type { Adapter, Caller, Identity, Logger } from 'ultimabase'
import {
	allow,
	defineApp,
	defineModel,
	master,
	memory,
	PublicError,
} from 'ultimabase'
import { z } from 'zod'
import type { FileInput, FilesOptions } from '../index.ts'
import { file, filesPlugin, memoryFiles } from '../index.ts'

export const M = { as: master }
export const masterKey = 'test-master-key'
export const alice: Identity = { kind: 'user', user: { id: 'alice' } }
export const bob: Identity = { kind: 'user', user: { id: 'bob' } }

/** A 1×1 PNG. */
export const png: Uint8Array = Uint8Array.from(
	atob(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
	),
	(char) => char.charCodeAt(0),
)
export const pdf: Uint8Array = new TextEncoder().encode(
	'%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n',
)
export const text: Uint8Array = new TextEncoder().encode('a,b\n1,2\n')

export const Post = defineModel({
	name: 'Post',
	fields: (f) => ({
		title: f.string(),
		cover: file({
			optional: true,
			accept: ['image/*'],
			public: true,
			inline: {
				first: ({ body }) => body[0] ?? 0,
				named: { run: ({ name }) => name, schema: z.string() },
			},
			variants: {
				thumb: ({ body }) => ({ body: body.slice(0, 16), type: 'image/webp' }),
			},
		}),
		doc: file({ optional: true, accept: ['application/pdf', 'text/csv'] }),
		attachments: file({ list: true, maxSize: 1024 }),
		// Derived from the cover's inline value in the same write (D-412).
		coverName: f.string({ optional: true }),
	}),
}).with({
	access: {
		read: allow.public,
		create: allow.public,
		update: allow.public,
		delete: allow.public,
	},
	hooks: {
		beforeCreate: ({ data }) => {
			data.coverName = data.cover?.inline.named ?? null
		},
		beforeUpdate: ({ data }) => {
			if (data.cover !== undefined) {
				data.coverName = data.cover?.inline.named ?? null
			}
		},
	},
})

// Fields whose upload fails: a variant that throws, inline values too large
// or not of their schema.
export const Failing = defineModel({
	name: 'Failing',
	fields: () => ({
		image: file({
			optional: true,
			variants: {
				thumb: () => {
					throw new Error('No thumbnail.')
				},
			},
		}),
		large: file({ optional: true, inline: { big: () => 'x'.repeat(3000) } }),
		typed: file({
			optional: true,
			inline: { count: { run: () => 'one', schema: z.number() } },
		}),
	}),
})

// A variant whose bytes are its type, a type a browser runs.
export const Page = defineModel({
	name: 'Page',
	fields: () => ({
		markup: file({
			optional: true,
			variants: { copy: ({ body }) => ({ body, type: 'application/xml' }) },
		}),
	}),
})

/** Alice pays; anyone else is on the free plan. */
const pays = (caller: Caller): boolean =>
	caller.kind === 'user' && caller.user.id === 'alice'

// Upload rules of the caller (D-402): 1 KB, a PNG or a PDF for Alice; 100
// bytes and a PNG for the others, and no PNG that moves, which the test
// marks with an `acTL` it appends: the application's own check.
/** Whether the types of `Avatar.paired` were asked for. */
let asked = false

export const Avatar = defineModel({
	name: 'Avatar',
	fields: () => ({
		image: file({
			optional: true,
			maxSize: async ({ caller }) => (pays(caller) ? 1024 : 100),
			accept: ({ caller }) =>
				pays(caller) ? ['image/png', 'application/pdf'] : ['image/png'],
			check: async ({ body, caller }) => {
				if (!pays(caller) && new TextDecoder().decode(body).endsWith('acTL')) {
					throw new PublicError(
						'ANIMATED_IMAGE',
						'Animated images need a plan.',
					)
				}
			},
		}),
		// Rules that give no size or no types: the application's error.
		noSize: file({ optional: true, maxSize: () => 0 }),
		noTypes: file({ optional: true, accept: () => ['image'] }),
		// Rules run at once: its size is given only once its types were asked.
		paired: file({
			optional: true,
			maxSize: async () => {
				await Promise.resolve()
				const both = asked
				asked = false
				return both ? 1024 : 0
			},
			accept: () => {
				asked = true
				return ['image/png']
			},
		}),
	}),
})

// Read by its author only, its note by Master only, and refused to Bob with
// a rule's own error: `files.copy` reads a source by these rules (D-416).
export const Report = defineModel({
	name: 'Report',
	fields: (f) => ({
		author: f.string(),
		picture: file({ optional: true }),
		note: file({ optional: true }).with({ access: { read: allow.private } }),
	}),
}).with({
	access: {
		read: ({ caller, where }) => {
			if (caller.kind === 'user' && caller.user.id === 'bob') {
				throw new PublicError('PLAN_REQUIRED', 'Reports need a plan.')
			}
			return where({ author: caller.kind === 'user' ? caller.user.id : '' })
		},
		create: allow.public,
	},
})

/** The test PNG padded to 100 bytes: what a scan's transform renders. */
export const rendered: Uint8Array = Uint8Array.from([
	...png,
	...new Uint8Array(100 - png.length),
])

/** What the mistaken transform gives, by the name of the file sent. */
const mistakes: { readonly [name: string]: FileInput } = {
	renamed: { body: rendered, type: 'image/png', name: 'b.png' },
	mislabeled: { body: png, type: 'image/webp', name: 'a.webp' },
	refused: { body: pdf, type: 'application/pdf', name: 'a.pdf' },
	unnamed: { body: png, type: 'image/png', name: '' },
}

// Transforms (D-420): a scan sent as a PDF of 70 bytes at most, stored as a
// PNG of 100, which its inline value and its variant read; a field whose
// transform only does what the file's name says.
export const Scan = defineModel({
	name: 'Scan',
	fields: () => ({
		page: file({
			optional: true,
			accept: ['application/pdf', 'image/png'],
			maxSize: 70,
			check: ({ type }) => {
				if (type !== 'application/pdf') {
					throw new PublicError('NOT_A_SCAN', 'A scan is a PDF.')
				}
			},
			transform: ({ body, name }) => {
				if (new TextDecoder().decode(body).includes('broken')) {
					throw new PublicError('UNREADABLE_SCAN', 'The scan is unreadable.')
				}
				const named = name.replace(/\.pdf$/u, '.png')
				return { body: rendered, type: 'image/png', name: named }
			},
			inline: { made: ({ type, name }) => `${type} ${name}` },
			variants: {
				thumb: ({ body }) => ({ body: body.slice(0, 16), type: 'image/png' }),
			},
		}),
		mistaken: file({
			optional: true,
			accept: ['image/png', 'image/webp', 'text/csv'],
			transform: ({ name }) => {
				const made = mistakes[name]
				if (made === undefined) throw new Error('No transform.')
				return made
			},
		}),
	}),
})

/** Records the warnings, and the URL the HTTP plugin listens on. */
export function logging(warnings: unknown[], urls: string[] = []): Logger {
	const logger: Logger = {
		info: (first) => {
			const said = typeof first === 'string' ? first : ''
			const url = /^Listening on (.*)\.$/.exec(said)?.[1]
			if (url !== undefined) urls.push(url)
		},
		warn: (first) => {
			warnings.push(first)
		},
		error: () => undefined,
		child: () => logger,
	}
	return logger
}

/** A started application on a free port, and its storage. */
export async function started(
	options: Partial<FilesOptions> = {},
	database: Adapter = memory(),
) {
	const storage = memoryFiles()
	const warnings: unknown[] = []
	const urls: string[] = []
	const app = defineApp({
		database,
		plugins: [httpPlugin({ port: 0 }), filesPlugin({ storage, ...options })],
		models: [Post, Failing, Page, Avatar, Report, Scan],
		masterKey,
		logger: logging(warnings, urls),
	})
	await app.start()
	return { app, storage, warnings, url: urls[0] ?? '' }
}
