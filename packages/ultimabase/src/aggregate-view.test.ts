// An aggregate on `memory()` (D-440): the maximum, minimum, sum or average
// of a field of the rows its view keeps, as each caller reads them, `null`
// without one; read, filtered and sorted on, never written. With
// `readRule: false`, a count or an aggregate reads past the target's read
// rule, its `beforeFind` still narrowing.
import { asUser } from '@ultimabase/testing'
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	expectTypeOf,
	it,
} from 'vitest'
import { query } from './engine.ts'
import type { FieldShape } from './model.ts'
import {
	allow,
	defineApp,
	defineModel,
	definePlugin,
	master,
	memory,
} from './index.ts'

const users = definePlugin({ name: 'users', userModel: true })

const Account = defineModel({
	name: 'Account',
	use: [users.use()],
	fields: (f) => ({ name: f.string() }),
}).with({ access: allow.public })

const Case = defineModel({
	name: 'Case',
	fields: (f) => ({
		title: f.string(),
		reports: f.many(() => Report, { inverse: 'case' }),
		lastSeen: f.max(() => Report, { from: 'reports', field: 'seenAt' }),
		lastCreated: f.max(() => Report, { from: 'reports', field: 'createdAt' }),
		lowest: f.min(() => Report, { from: 'reports', field: 'score' }),
		worst: f.max(() => Report, { from: 'reports', field: 'level' }),
		total: f.sum(() => Report, { from: 'reports', field: 'score' }),
		mean: f.avg(() => Report, { from: 'reports', field: 'score' }),
		cost: f.sum(() => Report, { from: 'reports', field: 'price' }),
		meanCost: f.avg(() => Report, { from: 'reports', field: 'price' }),
		openTotal: f.sum(() => Report, { from: 'reports', field: 'score' }),
		allTotal: f.sum(() => Report, {
			from: 'reports',
			field: 'score',
			readRule: false,
		}),
		allCount: f.count(() => Report, { from: 'reports', readRule: false }),
	}),
}).with({
	access: allow.public,
	relations: {
		openTotal: { where: ({ where }) => where({ open: true }) },
	},
})

const Report = defineModel({
	name: 'Report',
	fields: (f) => ({
		open: f.boolean(),
		hidden: f.boolean({ default: false }),
		trashed: f.boolean({ default: false }),
		score: f.number({ integer: true, optional: true }),
		price: f.decimal({ precision: 8, scale: 2 }),
		level: f.enumOf(['high', 'low']),
		seenAt: f.dateTime(),
		case: f.one(() => Case),
		reporter: f.one(() => Account, { optional: true }),
	}),
}).with({
	access: {
		read: ({ where }) => where({ hidden: false }),
		create: allow.public,
		update: allow.public,
	},
	hooks: { beforeFind: ({ where }) => where({ trashed: false }) },
})

const M = { as: master }
const day = (n: number) => new Date(Date.UTC(2026, 0, n))

const typed = () => [
	Case.create(
		// @ts-expect-error -- an aggregate is read-only
		{ data: { title: 'Kiln', total: 1 } },
		M,
	),
	// @ts-expect-error -- a maximum of a date takes a date
	Case.findMany({ where: { lastSeen: { gt: 1 } } }, M),
	// @ts-expect-error -- an aggregate reads a value, shaped by nothing
	Case.findMany({ select: { total: { select: { id: true } } } }, M),
	// @ts-expect-error -- `_count` counts relations, not aggregates
	Case.findMany({ select: { _count: { select: { total: true } } } }, M),
]

let app: ReturnType<typeof defineApp>
let loom = ''

const titles = (rows: readonly { readonly title: string }[]) =>
	rows.map((row) => row.title)

describe('an aggregate', () => {
	beforeEach(async () => {
		app = defineApp({
			database: memory(),
			models: [Account, Case, Report],
			plugins: [users.plugin()],
		})
		await app.start()
		loom = (await Case.create({ data: { title: 'Loom' } }, M)).id
		const mill = (await Case.create({ data: { title: 'Mill' } }, M)).id
		await Case.create({ data: { title: 'Kiln' } }, M)
		const reports = [
			[loom, true, 4, '1.25', 'low', 3, false],
			[loom, false, 2, '2.50', 'high', 5, false],
			[loom, true, null, '0.10', 'low', 9, true],
			[mill, true, 7, '10.00', 'low', 1, false],
			[mill, false, null, '0.05', 'low', 2, false],
		] as const
		for (const [id, open, score, price, level, at, hidden] of reports) {
			const data = { open, score, price, level, seenAt: day(at), hidden }
			await Report.create({ data: { ...data, case: { connect: { id } } } }, M)
		}
	})

	afterEach(async () => {
		await app.stop()
	})

	it('reads each value of the rows its view keeps, null without one', async () => {
		expect(typed).toBeTypeOf('function')
		const rows = await Case.findMany(
			{
				orderBy: { title: 'asc' },
				select: {
					title: true,
					lastSeen: true,
					lowest: true,
					worst: true,
					total: true,
					mean: true,
					cost: true,
					meanCost: true,
					openTotal: true,
				},
			},
			{ as: asUser({ id: 'u' }) },
		)
		// Loom's hidden report is out: its read rule keeps two of three.
		expect(rows).toStrictEqual([
			{
				title: 'Kiln',
				lastSeen: null,
				lowest: null,
				worst: null,
				total: null,
				mean: null,
				cost: null,
				meanCost: null,
				openTotal: null,
			},
			{
				title: 'Loom',
				lastSeen: day(5),
				lowest: 2,
				worst: 'low',
				total: 6,
				mean: 3,
				cost: '3.75',
				meanCost: 1.875,
				openTotal: 4,
			},
			{
				title: 'Mill',
				lastSeen: day(2),
				lowest: 7,
				worst: 'low',
				total: 7,
				mean: 7,
				cost: '10.05',
				meanCost: 5.025,
				openTotal: 7,
			},
		])
		const [first] = rows
		expectTypeOf(first?.lastSeen).toEqualTypeOf<Date | null | undefined>()
		expectTypeOf(first?.total).toEqualTypeOf<number | null | undefined>()
		expectTypeOf(first?.mean).toEqualTypeOf<number | null | undefined>()
		expectTypeOf(first?.cost).toEqualTypeOf<string | null | undefined>()
		expectTypeOf(first?.meanCost).toEqualTypeOf<number | null | undefined>()
		expectTypeOf(first?.worst).toEqualTypeOf<
			'high' | 'low' | null | undefined
		>()
		const created = await Case.findFirst(
			{ where: { id: loom }, include: { lastCreated: true } },
			M,
		)
		expectTypeOf(created?.lastCreated).toEqualTypeOf<Date | null | undefined>()
		expect(created?.lastCreated).toBeInstanceOf(Date)
		const plain = await Case.findFirst({ where: { id: loom } }, M)
		expect(plain).not.toHaveProperty('total')
	})

	it('filters on its value with its type, null included', async () => {
		const as = asUser({ id: 'u' })
		const find = async (where: Parameters<typeof Case.findMany>[0]) =>
			titles(
				await Case.findMany({ ...where, orderBy: { title: 'asc' } }, { as }),
			)
		expect(await find({ where: { total: { gte: 6 } } })).toStrictEqual([
			'Loom',
			'Mill',
		])
		expect(await find({ where: { total: null } })).toStrictEqual(['Kiln'])
		expect(await find({ where: { total: { not: null } } })).toStrictEqual([
			'Loom',
			'Mill',
		])
		expect(await find({ where: { lastSeen: { gt: day(3) } } })).toStrictEqual([
			'Loom',
		])
		expect(await find({ where: { cost: { lt: '4.00' } } })).toStrictEqual([
			'Loom',
		])
		expect(await find({ where: { mean: 7 } })).toStrictEqual(['Mill'])
		expect(await find({ where: { worst: 'low' } })).toStrictEqual([
			'Loom',
			'Mill',
		])
		// A sum may pass its field's own bounds.
		expect(await find({ where: { total: { gt: 6.5 } } })).toStrictEqual([
			'Mill',
		])
	})

	it('sorts by its value, null where nulls says', async () => {
		const as = asUser({ id: 'u' })
		const sorted = async (orderBy: Parameters<typeof Case.findMany>[0]) =>
			titles(await Case.findMany(orderBy, { as }))
		expect(await sorted({ orderBy: { total: 'desc' } })).toStrictEqual([
			'Kiln',
			'Mill',
			'Loom',
		])
		expect(
			await sorted({ orderBy: { total: { sort: 'desc', nulls: 'last' } } }),
		).toStrictEqual(['Mill', 'Loom', 'Kiln'])
		expect(
			await sorted({ orderBy: { cost: { sort: 'asc', nulls: 'first' } } }),
		).toStrictEqual(['Kiln', 'Loom', 'Mill'])
		expect(await sorted({ orderBy: { lastSeen: 'asc' } })).toStrictEqual([
			'Mill',
			'Loom',
			'Kiln',
		])
	})

	it('refuses an operand of another type, a shape, _count and a write', async () => {
		const as = asUser({ id: 'u' })
		const read = (args: object, caller: unknown = as) =>
			query('Case', 'findMany', args, { as: caller })
		await expect(read({ where: { total: { gt: 'many' } } })).rejects.toThrow(
			'where.total.gt must be a finite number.',
		)
		await expect(read({ where: { total: { contains: 'a' } } })).rejects.toThrow(
			"Unknown key 'where.total.contains' on Report.",
		)
		await expect(
			read({ where: { lastSeen: { gt: 3 } } }, master),
		).rejects.toThrow('where.lastSeen.gt does not fit Report.seenAt.')
		await expect(
			read({ where: { cost: { gt: 'x' } } }, master),
		).rejects.toThrow(
			"where.cost.gt must be a decimal string, such as '12.50'.",
		)
		await expect(
			read({ select: { total: { select: { id: true } } } }, master),
		).rejects.toThrow('select.total must be a boolean.')
		await expect(
			read({ select: { _count: { select: { total: true } } } }, master),
		).rejects.toThrow("Unknown key 'select._count.select.total' on Case.")
		await expect(
			query('Case', 'create', { data: { title: 'Kiln', total: 1 } }, M),
		).rejects.toThrow("Unknown key 'data.total' on Case.")
		await expect(
			query('Case', 'aggregate', { _sum: { total: true } }, M),
		).rejects.toThrow('_sum.total is a relation, which cannot be aggregated.')
	})

	it('stays out of _count: true, which counts the relations only', async () => {
		const rows = await Case.findMany(
			{ where: { title: 'Loom' }, select: { _count: true } },
			M,
		)
		expect(rows).toEqual([{ _count: { reports: 3 } }])
	})

	it('reads past the read rule with readRule false, beforeFind still narrows', async () => {
		const as = asUser({ id: 'u' })
		const read = async () =>
			Case.findFirst(
				{
					where: { id: loom },
					select: { total: true, allTotal: true, allCount: true },
				},
				{ as },
			)
		// The hidden report has no score: its row counts, its value is null.
		expect(await read()).toStrictEqual({ total: 6, allTotal: 6, allCount: 3 })
		const [hidden] = await Report.findMany(
			{ where: { case: { is: { id: loom } }, hidden: true } },
			M,
		)
		await Report.update(
			{ where: { id: String(hidden?.id) }, data: { score: 10 } },
			M,
		)
		expect(await read()).toStrictEqual({ total: 6, allTotal: 16, allCount: 3 })
		await Report.update(
			{ where: { id: String(hidden?.id) }, data: { trashed: true } },
			M,
		)
		expect(await read()).toStrictEqual({ total: 6, allTotal: 6, allCount: 2 })
		const kept = await Case.findMany(
			{ where: { allCount: { gte: 2 }, allTotal: { gt: 6 } } },
			{ as },
		)
		expect(titles(kept)).toStrictEqual(['Mill'])
		// The rows themselves stay out of every read.
		const rows = await Case.findFirst(
			{
				where: { id: loom },
				select: { reports: { select: { hidden: true } } },
			},
			{ as },
		)
		expect(rows?.reports).toStrictEqual([{ hidden: false }, { hidden: false }])
	})
})

/** Starts an application whose `Story.score` is a `kind` of `options`. */
const start = async (
	kind: 'max' | 'sum',
	options: object,
	ruled = false,
): Promise<void> => {
	const Story = defineModel({
		name: 'Story',
		fields: (f) => ({
			votes: f.many(() => Vote, { inverse: 'story' }),
			score: f[kind](() => Vote, {
				from: 'votes',
				field: 'weight',
				...options,
			}) as FieldShape,
		}),
	})
	const Vote = defineModel({
		name: 'Vote',
		fields: (f) => ({
			weight: ruled
				? f.number().with({ access: { read: () => false } })
				: f.number(),
			note: f.string(),
			tags: f.string({ list: true }),
			data: f.json(),
			story: f.one(() => Story),
		}),
	})
	const started = defineApp({ database: memory(), models: [Story, Vote] })
	await started.start()
	await started.stop()
}

describe('the start of an aggregate', () => {
	it('takes a field its aggregate takes, without a read rule', async () => {
		await expect(start('sum', {})).resolves.toBeUndefined()
		await expect(start('max', { field: 'note' })).resolves.toBeUndefined()
		await expect(start('max', { field: 'updatedAt' })).resolves.toBeUndefined()
		await expect(start('sum', { readRule: false })).resolves.toBeUndefined()
		await expect(start('sum', { from: undefined })).rejects.toThrow(
			'Story.score: an aggregate names its many with from.',
		)
		await expect(start('sum', { field: undefined })).rejects.toThrow(
			'Story.score names the field it aggregates with field.',
		)
		await expect(start('sum', { field: 'note' })).rejects.toThrow(
			'Story.score.field: Vote.note is a string field; sum takes number, decimal fields.',
		)
		await expect(start('max', { field: 'tags' })).rejects.toThrow(
			'Story.score.field is a list, which cannot be aggregated.',
		)
		await expect(start('max', { field: 'data' })).rejects.toThrow(
			'Story.score.field is json, which cannot be aggregated.',
		)
		await expect(start('max', { field: 'story' })).rejects.toThrow(
			'Story.score.field is a relation, which cannot be aggregated.',
		)
		await expect(start('max', { field: 'missing' })).rejects.toThrow(
			"Unknown key 'Story.score.field' on Vote.",
		)
		await expect(start('sum', {}, true)).rejects.toThrow(
			'Story.score.field: Vote.weight has a read rule, so its sum would show what its caller may not read.',
		)
	})
})
