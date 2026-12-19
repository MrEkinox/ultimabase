// A live read follows a count (D-438) as it follows an exists, and its
// `distinct` keys too, and an aggregate's field (D-440): a write that changes
// the value sends it again, and a filter on it adds or removes the row. A
// virtual that needs a view follows it too (D-456).
import { asUser } from '@ultimabase/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { PluginTypes } from 'ultimabase'
import {
	allow,
	defineApp,
	defineModel,
	definePlugin,
	master,
	memory,
} from 'ultimabase'
import type { LiveMessage, Realtime, RealtimeApi } from './index.ts'
import { realtime, realtimePlugin } from './index.ts'

const M = { as: master }

const users = definePlugin({ name: 'users', userModel: true })

const Account = defineModel({
	name: 'Account',
	use: [users.use(), realtime()],
	fields: (f) => ({ name: f.string(), listed: f.boolean() }),
}).with({
	// An unlisted account is one its reports count as no reporter.
	access: { read: ({ where }) => where({ listed: true }) },
})

const Desk = defineModel({
	name: 'Desk',
	use: [realtime()],
	fields: (f) => ({
		name: f.string(),
		cases: f.many(() => Case, { inverse: 'desk' }),
	}),
}).with({ access: allow.public })

const Case = defineModel({
	name: 'Case',
	use: [realtime()],
	fields: (f) => ({
		title: f.string(),
		desk: f.one(() => Desk, { optional: true }),
		reports: f.many(() => Report, { inverse: 'case' }),
		openCount: f.count(() => Report, { from: 'reports' }),
		reporterCount: f.count(() => Report, {
			from: 'reports',
			distinct: ['reporter'],
		}),
		topicCount: f.count(() => Report, {
			from: 'reports',
			distinct: ['topic'],
		}),
		weight: f.sum(() => Report, { from: 'reports', field: 'weight' }),
		load: f.virtual(z.string(), { needs: ['openCount', 'weight'] }),
	}),
}).with({
	access: allow.public,
	relations: {
		openCount: { where: ({ where }) => where({ open: true }) },
	},
	virtuals: {
		load: {
			run: ({ record }) => `${record.openCount}/${record.weight ?? 0}`,
		},
	},
})

const Report = defineModel({
	name: 'Report',
	use: [realtime()],
	fields: (f) => ({
		open: f.boolean(),
		topic: f.string({ default: 'misc' }),
		weight: f.number({ default: 1 }),
		case: f.one(() => Case),
		reporter: f.one(() => Account, { optional: true }),
	}),
}).with({ access: allow.public })

interface Watching extends PluginTypes {
	readonly name: 'watching'
	readonly requires: Realtime
}
let api: RealtimeApi | undefined
const watching = definePlugin<Watching>({
	name: 'watching',
	manifest: {
		name: 'watching',
		version: '1.0.0',
		peerDependencies: { ultimabase: '*' },
	},
	requires: { realtime: realtimePlugin },
	api: ({ plugins }) => {
		api = plugins.realtime
	},
	identify: async () => asUser({ id: 'viewer' }),
})

let app: ReturnType<typeof defineApp> | undefined
let ada = ''
let eve = ''
let loom = ''
let mill = ''

beforeEach(async () => {
	app = defineApp({
		database: memory(),
		models: [Account, Desk, Case, Report],
		plugins: [users.plugin(), realtimePlugin(), watching.plugin()],
	})
	await app.start()
	const account = async (name: string) =>
		(await Account.create({ data: { name, listed: true } }, M)).id
	ada = await account('Ada')
	eve = await account('Eve')
	const front = await Desk.create({ data: { name: 'Front' } }, M)
	const desk = { connect: { id: front.id } }
	loom = (await Case.create({ data: { title: 'Loom', desk } }, M)).id
	mill = (await Case.create({ data: { title: 'Mill', desk } }, M)).id
	// Loom's reporters: Ada, Eve and none.
	for (const reporter of [ada, eve, undefined]) {
		const data = {
			open: true,
			case: { connect: { id: loom } },
			...(reporter && { reporter: { connect: { id: reporter } } }),
		}
		await Report.create({ data }, M)
	}
})

afterEach(async () => {
	await app?.stop()
})

/** The messages of a live list of `model`, read with `args`. */
async function followed(args: object, model = 'Case'): Promise<LiveMessage[]> {
	if (api === undefined) throw new Error('No realtime API.')
	const viewer = await api.connect(new Request('http://localhost/'))
	const seen: LiveMessage[] = []
	await viewer.list(
		model,
		{ first: 10, orderBy: { title: 'asc' }, ...args },
		(message) => seen.push(message),
	)
	await vi.waitFor(() => expect(seen).toHaveLength(1))
	return seen
}

/** The change of `seen`'s message `at` that upserts the case `title`. */
const upserted = (seen: readonly LiveMessage[], at: number, title: string) => {
	const message = JSON.stringify(seen[at])
	const start = message.indexOf(`"title":"${title}"`)
	return start === -1
		? undefined
		: message.slice(start, message.indexOf('}', start))
}

describe('a live list of a virtual that needs a view', () => {
	it('sends the virtual again when a row its view reads changes', async () => {
		const shown = await followed({ select: { title: true, load: true } })
		expect(shown[0]).toMatchObject({
			rows: [
				{ title: 'Loom', load: '3/3' },
				{ title: 'Mill', load: '0/0' },
			],
		})
		const data = { open: true, weight: 4, case: { connect: { id: mill } } }
		await Report.create({ data }, M)
		await vi.waitFor(() => expect(shown).toHaveLength(2))
		expect(upserted(shown, 1, 'Mill')).toContain('"load":"1/4"')
	})
})

describe('a live list of a count', () => {
	it('sends the number again when a counted row or a key changes', async () => {
		const shown = await followed({
			select: {
				title: true,
				openCount: true,
				reporterCount: true,
				topicCount: true,
			},
		})
		expect(shown[0]).toMatchObject({
			rows: [
				{ title: 'Loom', openCount: 3, reporterCount: 3, topicCount: 1 },
				{ title: 'Mill', openCount: 0, reporterCount: 0, topicCount: 0 },
			],
		})
		// A key the view does not filter on: Eve's report becomes Ada's.
		const [report] = await Report.findMany(
			{ where: { reporter: { is: { id: eve } } } },
			M,
		)
		const id = report?.id ?? ''
		await Report.update(
			{ where: { id }, data: { reporter: { connect: { id: ada } } } },
			M,
		)
		await vi.waitFor(() => expect(shown).toHaveLength(2))
		expect(upserted(shown, 1, 'Loom')).toContain('"reporterCount":2')
		// The key's target the read rule hides: Ada unlisted is a `null` key,
		// as no reporter is.
		await Account.update({ where: { id: ada }, data: { listed: false } }, M)
		await vi.waitFor(() => expect(shown).toHaveLength(3))
		expect(upserted(shown, 2, 'Loom')).toContain('"reporterCount":1')
		expect(upserted(shown, 2, 'Loom')).toContain('"openCount":3')
		// A row the view keeps, then one it no longer keeps.
		const data = { open: true, case: { connect: { id: mill } } }
		await Report.create({ data }, M)
		await vi.waitFor(() => expect(shown).toHaveLength(4))
		expect(upserted(shown, 3, 'Mill')).toContain('"openCount":1')
		await Report.update({ where: { id }, data: { open: false } }, M)
		await vi.waitFor(() => expect(shown).toHaveLength(5))
		expect(upserted(shown, 4, 'Loom')).toContain('"openCount":2')
		// A key no filter reads.
		await Report.update({ where: { id }, data: { topic: 'noise' } }, M)
		await vi.waitFor(() => expect(shown).toHaveLength(6))
		expect(upserted(shown, 5, 'Loom')).toContain('"topicCount":2')
	})

	it('sends an aggregate again when its field changes', async () => {
		const shown = await followed({ select: { title: true, weight: true } })
		expect(shown[0]).toMatchObject({
			rows: [
				{ title: 'Loom', weight: 3 },
				{ title: 'Mill', weight: null },
			],
		})
		// A flush of its own, past the setup's writes.
		await Case.update({ where: { id: mill }, data: { title: 'Mint' } }, M)
		await vi.waitFor(() => expect(shown).toHaveLength(2))
		const [report] = await Report.findMany({}, M)
		const where = { id: report?.id ?? '' }
		await Report.update({ where, data: { weight: 5 } }, M)
		await vi.waitFor(() => expect(shown).toHaveLength(3))
		expect(upserted(shown, 2, 'Loom')).toContain('"weight":7')
	})

	it('sorts an included list again when a count changes', async () => {
		const cases = {
			take: 10,
			orderBy: [{ openCount: 'asc' }, { title: 'asc' }],
			select: { title: true },
		}
		const desks = await followed(
			{ orderBy: { name: 'asc' }, select: { name: true, cases } },
			'Desk',
		)
		const order = (at: number) =>
			JSON.stringify(desks[at])
				.match(/Loom|Mill/gu)
				?.join()
		// Loom's three open reports, Mill's none.
		expect(order(0)).toBe('Mill,Loom')
		// A flush of its own, past the setup's writes, which read the list again.
		const [{ id: front } = { id: '' }] = await Desk.findMany({}, M)
		await Desk.update({ where: { id: front }, data: { name: 'Back' } }, M)
		await vi.waitFor(() => expect(desks).toHaveLength(2))
		const where = { case: { is: { id: loom } } }
		await Report.updateMany({ where, data: { open: false } }, M)
		await vi.waitFor(() => expect(desks).toHaveLength(3))
		expect(order(2)).toBe('Loom,Mill')
	})

	it('adds and removes the rows its filter keeps', async () => {
		const kept = await followed({
			where: { openCount: { gte: 1 }, reporterCount: { lte: 1 } },
			select: { title: true },
		})
		expect(kept[0]).toMatchObject({ rows: [] })
		const data = { open: true, case: { connect: { id: mill } } }
		const { id } = await Report.create({ data }, M)
		await vi.waitFor(() => expect(kept).toHaveLength(2))
		expect(JSON.stringify(kept[1])).toContain('"title":"Mill"')
		// Eve unlisted, Loom counts Ada and a `null` key: two; Ada too, one.
		await Account.update({ where: { id: eve }, data: { listed: false } }, M)
		await Account.update({ where: { id: ada }, data: { listed: false } }, M)
		await vi.waitFor(() => expect(kept).toHaveLength(3))
		expect(JSON.stringify(kept[2])).toContain('"title":"Loom"')
		await Report.update({ where: { id }, data: { open: false } }, M)
		await vi.waitFor(() => expect(kept).toHaveLength(4))
		expect(kept[3]).toMatchObject({ changes: [{ remove: mill }] })
	})

	it('removes the row an aggregate it filters no longer keeps', async () => {
		const kept = await followed({
			where: { weight: { gte: 3 } },
			select: { title: true },
		})
		expect(kept[0]).toMatchObject({ rows: [{ title: 'Loom' }] })
		// A flush of its own, past the setup's writes.
		await Case.update({ where: { id: loom }, data: { title: 'Loft' } }, M)
		await vi.waitFor(() => expect(kept).toHaveLength(2))
		// Only the summed field changes: Loom's weight goes from 3 to 0.
		const where = { case: { is: { id: loom } } }
		await Report.updateMany({ where, data: { weight: 0 } }, M)
		await vi.waitFor(() => expect(kept).toHaveLength(3))
		expect(kept[2]).toMatchObject({ changes: [{ remove: loom }] })
	})

	it('reads the list again when a delete lowers a count it filters', async () => {
		const zed = await Case.create({ data: { title: 'Zed' } }, M)
		const kept = await followed({
			first: 2,
			where: { openCount: { lte: 1 } },
			select: { title: true },
		})
		// A flush of its own, past the setup's writes.
		await Case.update({ where: { id: zed.id }, data: { title: 'Zoe' } }, M)
		await vi.waitFor(() => expect(kept).toHaveLength(2))
		expect(JSON.stringify(kept[1])).not.toContain('"title":"Loom"')
		// Loom, before the full window, keeps one open report: it now passes,
		// though no row of the window had its deleted reports.
		const where = { case: { is: { id: loom } }, reporter: { isNot: null } }
		await Report.deleteMany({ where }, M)
		await vi.waitFor(() => expect(kept).toHaveLength(3))
		expect(kept[2]).toMatchObject({
			kind: 'reset',
			rows: [{ title: 'Loom' }, { title: 'Mill' }],
		})
	})
})
