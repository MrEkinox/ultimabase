// A model's routes (D-129): its list, its row, and its four writes, an
// upsert included (D-142), each one kernel query run as the request's
// caller, answered with the JSON the matching GraphQL field returns.
import type { Routes, StandardSchema } from '@ultimabase/http'
import { validate } from '@ultimabase/http'
import {
	badInput,
	connection,
	countedPage,
	pageArgs,
	readsNoRow,
	run,
} from '@ultimabase/http/internal'
import type { Caller, Row } from 'ultimabase'
import { InvalidQuery, PublicError } from 'ultimabase'
import type { Api, Args, Entry } from './entries.ts'
import type { Read } from './fields.ts'
import { defaultShape, defaultVirtuals, readerOf } from './fields.ts'
import { shaped } from './shapes.ts'
import { bounded } from './limits.ts'
import type { Live } from './streams.ts'
import { liveList, liveRow, wantsEvents } from './live.ts'
import type { Accepted } from './params.ts'
import { paramsOf } from './params.ts'
import { dataOf, isArgs, whereOf } from './values.ts'

/** Any JSON body: the kernel checks the data (D-129). */
export const anyBody: StandardSchema = {
	'~standard': { validate: (value) => ({ value }) },
}

const fieldParams: Accepted = { json: ['select', 'include'], text: [] }

/** The kernel read of one row's `select` or `include`. */
function oneRead(api: Api, entry: Entry, caller: Caller, url: string): Read {
	const params = paramsOf(url, fieldParams)
	const read = readerOf(api, caller.kind === 'master').fields(entry, params, '')
	bounded(api, caller, read.shape, 1)
	return read
}

/** `GET /api/posts`: a connection, or a list with `pagination: 'list'`. */
async function list(
	api: Api,
	entry: Entry,
	caller: Caller,
	url: string,
): Promise<unknown> {
	const counts = api.pagination === 'connection'
	const params = paramsOf(url, {
		json: [
			'where',
			'orderBy',
			'select',
			'include',
			...pageArgs(api.pagination).filter(
				(arg) => arg !== 'after' && arg !== 'before',
			),
			...(counts ? ['totalCount'] : []),
		],
		text: counts ? ['after', 'before'] : [],
	})
	const { totalCount, ...args } = params
	if (totalCount !== undefined && typeof totalCount !== 'boolean') {
		throw badInput('totalCount must be true or false.')
	}
	const read = readerOf(api, caller.kind === 'master').list(entry, args, '')
	// A count reads the rows it counts, however few the page returns.
	const size = totalCount === true ? Math.max(read.size, entry.take) : read.size
	const { relay } = read
	bounded(api, caller, read.shape, size, size + (relay === undefined ? 0 : 1))
	const { queries } = entry.exposed
	const where = read.read['where']
	const counting = () =>
		queries.count(where === undefined ? {} : { where }, { as: caller })
	// A count alone reads no row (D-226).
	if (totalCount === true && relay !== undefined && readsNoRow(read)) {
		const count = await counting()
		return { ...countedPage(relay, count), totalCount: count }
	}
	const rows = await queries.findMany(read.read, { as: caller })
	const node = (row: Row) => shaped(row, read.shape)
	if (relay === undefined) return rows.map(node)
	const page = connection(rows, relay, node)
	if (totalCount !== true) return page
	return { ...page, totalCount: await counting() }
}

const notFound = (entry: Entry): Error =>
	new PublicError('NOT_FOUND', `No ${entry.model.name} matches.`)

const written = (api: Api, entry: Entry, body: unknown): unknown =>
	isArgs(body) ? dataOf(api, entry.model.name, body, 'data') : body

const upsertKeys = new Set(['where', 'create', 'update'])

/** An upsert's body, its dates read; the kernel checks the rest (D-142). */
function upserting(api: Api, entry: Entry, body: unknown): Args {
	const { name } = entry.model
	if (!isArgs(body))
		throw new InvalidQuery('body', 'The body must be an object.')
	const read: { [key: string]: unknown } = {}
	for (const [key, value] of Object.entries(body)) {
		if (!upsertKeys.has(key)) {
			throw new InvalidQuery(key, `Unknown key '${key}' on ${name}.`)
		}
		if (!isArgs(value)) read[key] = value
		else if (key === 'where') read[key] = whereOf(api, name, value, key)
		else read[key] = dataOf(api, name, value, key)
	}
	return read
}

/** Each route of a visible model, under `base`; its reads live with `live`. */
export function modelRoutes(
	app: Routes,
	api: Api,
	entry: Entry,
	base: string,
	live: Live | undefined,
): void {
	const path = `${base}/${entry.plural}`
	const { queries } = entry.exposed
	// A deleted row as it was, without its relations or its virtuals, as
	// GraphQL's `DeletedPost` (D-107).
	const virtuals = new Set(defaultVirtuals(entry))
	const deleted = {
		fields: defaultShape(entry).fields.filter(
			({ name }) => !virtuals.has(name),
		),
	}
	app.get(path, async (c) => {
		const { caller } = c.var
		if (wantsEvents(c.req.raw)) {
			return liveList(api, live, entry, caller, c.req.raw)
		}
		return c.json(await run(() => list(api, entry, caller, c.req.url)))
	})
	/** The row `query` returns, shaped as `url` asks. */
	const one = async (
		caller: Caller,
		url: string,
		query: (read: Args, as: { as: Caller }) => Promise<Row | null>,
	): Promise<unknown> => {
		const { row, shape } = await run(async () => {
			const fields = oneRead(api, entry, caller, url)
			return { row: await query(fields.read, { as: caller }), ...fields }
		})
		if (row === null) throw notFound(entry)
		return shaped(row, shape)
	}
	app.get(`${path}/:id`, async (c) => {
		const { caller } = c.var
		const id = c.req.param('id')
		if (wantsEvents(c.req.raw)) {
			return liveRow(api, live, entry, caller, c.req.raw, id)
		}
		return c.json(
			await one(caller, c.req.url, async (read, as) =>
				queries.findUnique({ ...read, where: { id } }, as),
			),
		)
	})
	app.post(path, validate('json', anyBody), async (c) => {
		const body: unknown = c.req.valid('json')
		const row = await one(c.var.caller, c.req.url, async (read, as) =>
			queries.create({ ...read, data: written(api, entry, body) }, as),
		)
		return c.json(row, 201)
	})
	// 201 when it created the row, 200 when it updated it (D-142).
	app.put(path, validate('json', anyBody), async (c) => {
		const body: unknown = c.req.valid('json')
		const { caller } = c.var
		const { row, created, shape } = await run(async () => {
			const fields = oneRead(api, entry, caller, c.req.url)
			const args = { ...fields.read, ...upserting(api, entry, body) }
			const upserted = await entry.exposed.upsert(args, { as: caller })
			return { ...upserted, shape: fields.shape }
		})
		return c.json(shaped(row, shape), created ? 201 : 200)
	})
	app.patch(`${path}/:id`, validate('json', anyBody), async (c) => {
		const body: unknown = c.req.valid('json')
		const where = { id: c.req.param('id') }
		return c.json(
			await one(c.var.caller, c.req.url, async (read, as) =>
				queries.update({ ...read, where, data: written(api, entry, body) }, as),
			),
		)
	})
	app.delete(`${path}/:id`, async (c) => {
		const { caller } = c.var
		const row = await run(async () => {
			paramsOf(c.req.url, { json: [], text: [] })
			return queries.delete(
				{ where: { id: c.req.param('id') } },
				{ as: caller },
			)
		})
		return c.json(shaped(row, deleted))
	})
}
