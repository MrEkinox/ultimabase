// Plugin field types over GraphQL (D-122): read as `toJSON` gives and
// written through `schema`, as `JSON` or typed by their shape (D-152);
// filtered on their presence alone (D-404), never sorted.
import { httpPlugin } from '@ultimabase/http'
import type { GraphQLSchema } from 'graphql'
import { printType } from 'graphql'
import type { Logger, PluginTypes } from 'ultimabase'
import {
	allow,
	defineApp,
	defineFieldType,
	defineModel,
	definePlugin,
	memory,
} from 'ultimabase'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { z } from 'zod'
import { graphql, graphqlPlugin } from './index.ts'
import { asMaster, post } from './test/app.ts'

interface Tags extends PluginTypes {
	readonly name: 'tags'
}
const tags = definePlugin<Tags>({
	name: 'tags',
	manifest: {
		name: 'test-tags',
		version: '1.0.0',
		peerDependencies: { ultimabase: '*' },
	},
})

/** Tags a client sends as a list, which code reads as a Set. */
const tagSet = defineFieldType({
	plugin: 'tags',
	stored: (f) => f.string({ list: true }),
	decode: (stored) => new Set(stored),
	encode: (value) => [...value].toSorted(),
	schema: z
		.array(z.string())
		.or(z.set(z.string()))
		.transform((value) => new Set(value)),
	toJSON: (value) => [...value].toSorted(),
})

/** A place code reads as a tuple and clients as its shape says. */
const place = defineFieldType({
	plugin: 'tags',
	stored: (f) => f.json({ optional: true }),
	decode: (stored) => z.tuple([z.number(), z.number()]).parse(stored),
	encode: (value) => value,
	schema: z.tuple([z.number(), z.number()]),
	toJSON: ([lat, lng]) => ({ lat, lng, at: { label: `${lat},${lng}` } }),
	shape: z.object({
		lat: z.number(),
		lng: z.number(),
		at: z.object({ label: z.string() }),
	}),
})

/** Stops a field type keeps as a list of its own, stored as JSON (D-404). */
const route = defineFieldType({
	plugin: 'tags',
	options: ['list'],
	stored: (f, _options: { readonly list?: boolean }) => f.json({ default: [] }),
	decode: (stored): string[] => z.array(z.string()).parse(stored),
	encode: (value) => value,
	schema: (_options: { readonly list?: boolean }) => z.array(z.string()),
	toJSON: (value) => value,
})

const Note = defineModel({
	name: 'Note',
	use: [graphql()],
	fields: (f) => ({
		body: f.string(),
		labels: tagSet({ default: ['draft'] }),
		where: place(),
		stops: route({ list: true, default: [] }),
	}),
}).with({ access: allow.readOnly })

let schema: GraphQLSchema | undefined
let url = ''
const lines: unknown[] = []
const logger: Logger = {
	info: (first) => {
		lines.push(first)
	},
	warn: () => {},
	error: () => {},
	child: () => logger,
}
const app = defineApp({
	database: memory(),
	plugins: [
		httpPlugin({ port: 0 }),
		tags.plugin(),
		graphqlPlugin({
			extend: (generated) => {
				schema = generated
				return generated
			},
		}),
	],
	models: [Note],
	masterKey: 'secret',
	logger,
})
beforeAll(async () => {
	await app.start()
	const line = lines.find(
		(first) => typeof first === 'string' && first.startsWith('Listening on'),
	)
	url = `${String(line).replace(/^Listening on (.*)\.$/, '$1')}/graphql`
})
afterAll(async () => app.stop())

const typeOf = (name: string): string => {
	const type = schema?.getType(name)
	return type === undefined ? 'none' : printType(type)
}

it('reads and writes JSON, and leaves a list out of filters and sorts', () => {
	expect(typeOf('Note')).toContain('  labels: JSON!\n')
	expect(typeOf('NoteCreateInput')).toContain('  labels: JSON\n')
	expect(typeOf('NoteWhereInput')).not.toContain('labels')
	expect(typeOf('NoteWhereInput')).not.toContain('stops')
	expect(typeOf('NoteOrderByInput')).not.toContain('labels')
	expect(typeOf('NoteOrderByInput')).not.toContain('where')
})

const only = (body: string) => ({
	data: { notes: { edges: [{ node: { body } }] } },
})

it('filters a single field on its presence alone (D-404)', async () => {
	expect(typeOf('NoteWhereInput')).toContain('  where: PresenceFilter\n')
	expect(typeOf('PresenceFilter')).toBe(
		'"""A plugin field: null, or { not: null }."""\ninput PresenceFilter {\n  not: JSON\n}',
	)
	await post(
		url,
		`mutation { a: createNote(data: { body: "here", where: [1, 2] }) { body }
			b: createNote(data: { body: "nowhere" }) { body } }`,
		undefined,
		asMaster,
	)
	const read = async (where: string) =>
		post(
			url,
			`{ notes(where: { body: { endsWith: "here" }, where: ${where} }) { edges { node { body } } } }`,
			undefined,
			asMaster,
		)
	expect(await read('{ not: null }')).toStrictEqual(only('here'))
	expect(await read('null')).toStrictEqual(only('nowhere'))
	expect(await read('{ not: [1, 2] }')).toMatchObject({
		errors: [
			{
				message:
					'where.where: Note.where is a tags field: a where filters its presence alone, null or { not: null }.',
				extensions: { code: 'BAD_USER_INPUT' },
			},
		],
	})
})

it('types a read by its shape, and takes JSON', async () => {
	expect(typeOf('Note')).toContain('  where: NoteWhere\n')
	expect(typeOf('NoteWhere')).toBe(
		'type NoteWhere {\n  lat: Float!\n  lng: Float!\n  at: NoteWhereAt!\n}',
	)
	expect(typeOf('NoteCreateInput')).toContain('  where: JSON\n')
	const created = await post(
		url,
		`mutation { createNote(data: { body: "p", where: [1, 2] }) { where { lat at { label } } } }`,
		undefined,
		asMaster,
	)
	expect(created).toStrictEqual({
		data: { createNote: { where: { lat: 1, at: { label: '1,2' } } } },
	})
})

it('writes through its schema and reads its toJSON', async () => {
	const created = await post(
		url,
		`mutation { a: createNote(data: { body: "a", labels: ["b", "a"] }) { labels }
			b: createNote(data: { body: "b" }) { labels } }`,
		undefined,
		asMaster,
	)
	expect(created).toStrictEqual({
		data: { a: { labels: ['a', 'b'] }, b: { labels: ['draft'] } },
	})
	const refused = await post(
		url,
		`mutation { createNote(data: { body: "c", labels: [1] }) { labels } }`,
		undefined,
		asMaster,
	)
	expect(refused).toMatchObject({
		errors: [{ extensions: { code: 'VALIDATION_FAILED' } }],
	})
})
