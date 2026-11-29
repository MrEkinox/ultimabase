// Plugin field types over REST (D-122): read as `toJSON` gives, described
// by their shape when they give one (D-152), any JSON otherwise; filtered on
// their presence alone (D-404).
import { httpPlugin } from '@ultimabase/http'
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
import { rest, restPlugin } from './index.ts'
import { asMaster, at, call } from './test/app.ts'

interface Places extends PluginTypes {
	readonly name: 'places'
}
const places = definePlugin<Places>({
	name: 'places',
	manifest: {
		name: 'test-places',
		version: '1.0.0',
		peerDependencies: { ultimabase: '*' },
	},
})

const pair = z.tuple([z.number(), z.number()])

/** A place code reads as a tuple and clients as its shape says. */
const place = defineFieldType({
	plugin: 'places',
	stored: (f) => f.json(),
	decode: (stored) => pair.parse(stored),
	encode: (value) => value,
	schema: pair,
	toJSON: ([lat, lng]) => ({ lat, lng }),
	shape: z.object({ lat: z.number(), lng: z.number() }),
})

/** The same place, optional and without a shape. */
const loose = defineFieldType({
	plugin: 'places',
	stored: (f) => f.json({ optional: true }),
	decode: (stored) => pair.parse(stored),
	encode: (value) => value,
	schema: pair,
	toJSON: ([lat, lng]) => ({ lat, lng }),
})

/** Tags stored as a list of the kernel's. */
const tags = defineFieldType({
	plugin: 'places',
	stored: (f) => f.string({ list: true }),
	decode: (stored) => stored,
	encode: (value) => value,
	schema: z.array(z.string()),
	toJSON: (value) => value,
})

/** Stops a field type keeps as a list of its own, stored as JSON. */
const route = defineFieldType({
	plugin: 'places',
	options: ['list'],
	stored: (f, _options: { readonly list?: boolean }) => f.json({ default: [] }),
	decode: (stored): string[] => z.array(z.string()).parse(stored),
	encode: (value) => value,
	schema: (_options: { readonly list?: boolean }) => z.array(z.string()),
	toJSON: (value) => value,
})

const Spot = defineModel({
	name: 'Spot',
	use: [rest()],
	fields: () => ({
		here: place(),
		there: loose(),
		tags: tags(),
		stops: route({ list: true, default: [] }),
	}),
}).with({ access: allow.readOnly })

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
	plugins: [httpPlugin({ port: 0 }), places.plugin(), restPlugin()],
	models: [Spot],
	masterKey: 'secret',
	logger,
})
let url = ''
beforeAll(async () => {
	await app.start()
	const line = lines.find(
		(first) => typeof first === 'string' && first.startsWith('Listening on'),
	)
	url = String(line).replace(/^Listening on (.*)\.$/, '$1')
})
afterAll(async () => app.stop())

it('reads its toJSON', async () => {
	const created = await call(url, 'POST', '/api/spots', {
		body: { here: [1, 2], there: [3, 4] },
		headers: asMaster,
	})
	expect(at(created.body, 'here')).toStrictEqual({ lat: 1, lng: 2 })
	expect(at(created.body, 'there')).toStrictEqual({ lat: 3, lng: 4 })
})

it('is described by its shape when read, any JSON when written', async () => {
	const { body } = await call(url, 'GET', '/api/openapi.json')
	const schema = (name: string) => at(body, 'components', 'schemas', name)
	expect(at(schema('Spot'), 'properties', 'here')).toStrictEqual({
		type: 'object',
		properties: { lat: { type: 'number' }, lng: { type: 'number' } },
		required: ['lat', 'lng'],
		additionalProperties: false,
	})
	expect(at(schema('Spot'), 'properties', 'there')).toStrictEqual({})
	expect(at(schema('SpotCreateInput'), 'properties', 'here')).toStrictEqual({})
})

it('is filtered on its presence alone (D-404)', async () => {
	const { body } = await call(url, 'GET', '/api/openapi.json')
	const schema = (name: string) => at(body, 'components', 'schemas', name)
	expect(at(schema('SpotWhereInput'), 'properties', 'there')).toStrictEqual({
		$ref: '#/components/schemas/PresenceFilter',
	})
	// A list is never null: no filter shows it.
	const filters = at(schema('SpotWhereInput'), 'properties')
	expect(filters).not.toHaveProperty('tags')
	expect(filters).not.toHaveProperty('stops')
	expect(schema('PresenceFilter')).toStrictEqual({
		description: 'A plugin field: null, or { not: null }.',
		anyOf: [
			{ type: 'null' },
			{
				type: 'object',
				properties: { not: { type: 'null' } },
				required: ['not'],
				additionalProperties: false,
			},
		],
	})
	await call(url, 'POST', '/api/spots', {
		body: { here: [5, 6] },
		headers: asMaster,
	})
	const heres = async (where: unknown) => {
		const query = `?where=${encodeURIComponent(JSON.stringify(where))}`
		const sent = await call(url, 'GET', `/api/spots${query}`, {
			headers: asMaster,
		})
		const edges = at(sent.body, 'edges')
		return Array.isArray(edges)
			? edges.map((edge) => at(edge, 'node', 'here'))
			: sent
	}
	expect(await heres({ there: null })).toStrictEqual([{ lat: 5, lng: 6 }])
	expect(await heres({ there: { not: null } })).toStrictEqual([
		{ lat: 1, lng: 2 },
	])
	expect(await heres({ there: [3, 4] })).toMatchObject({
		status: 400,
		body: {
			code: 'BAD_USER_INPUT',
			message:
				'where.there: Spot.there is a places field: a where filters its presence alone, null or { not: null }.',
			details: { path: 'where.there' },
		},
	})
})
