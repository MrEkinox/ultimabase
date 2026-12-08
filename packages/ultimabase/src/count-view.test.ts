// A count on `memory()` (D-438): how many rows its view keeps, or how many
// keys of its `distinct`, as each caller reads them; read as a number,
// filtered and sorted on it, never written nor counted by `_count`.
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
}).with({
	access: {
		// Each user reads their own account only.
		read: ({ caller, where }) =>
			caller.kind === 'master' ||
			where({ id: caller.kind === 'user' ? caller.user.id : '' }),
	},
})

const Case = defineModel({
	name: 'Case',
	fields: (f) => ({
		title: f.string(),
		reports: f.many(() => Report, { inverse: 'case' }),
		openCount: f.count(() => Report, { from: 'reports' }),
		hasOpen: f.exists(() => Report, { from: 'reports' }),
		reporterCount: f.count(() => Report, {
			from: 'reports',
			distinct: ['reporter'],
		}),
		pairCount: f.count(() => Report, {
			from: 'reports',
			distinct: ['open', 'reporter'],
		}),
	}),
}).with({
	access: allow.public,
	relations: {
		openCount: { where: ({ where }) => where({ open: true }) },
		hasOpen: { where: ({ where }) => where({ open: true }) },
		reporterCount: { where: ({ where }) => where({}) },
		pairCount: { where: ({ where }) => where({}) },
	},
})

const Report = defineModel({
	name: 'Report',
	fields: (f) => ({
		open: f.boolean(),
		hidden: f.boolean({ default: false }),
		case: f.one(() => Case),
		reporter: f.one(() => Account, { optional: true }),
	}),
}).with({
	access: { read: ({ where }) => where({ hidden: false }) },
})

const M = { as: master }

const typed = () => [
	Case.create(
		// @ts-expect-error -- a count is read-only
		{ data: { title: 'Kiln', openCount: 1 } },
		M,
	),
	// @ts-expect-error -- a count is never null
	Case.findMany({ where: { openCount: null } }, M),
	// @ts-expect-error -- a count takes the number operators
	Case.findMany({ where: { openCount: { some: {} } } }, M),
	// @ts-expect-error -- a count sorts by its number, with no nulls
	Case.findMany({ orderBy: { openCount: { sort: 'asc', nulls: 'last' } } }, M),
	// @ts-expect-error -- a count reads a number, shaped by nothing
	Case.findMany({ select: { openCount: { select: { id: true } } } }, M),
	// @ts-expect-error -- `_count` counts relations, not counts
	Case.findMany({ select: { _count: { select: { openCount: true } } } }, M),
]

let app: ReturnType<typeof defineApp>
let ada: string
let eve: string

const titles = (rows: readonly { readonly title: string }[]) =>
	rows.map((row) => row.title)

describe('a count', () => {
	beforeEach(async () => {
		app = defineApp({
			database: memory(),
			models: [Account, Case, Report],
			plugins: [users.plugin()],
		})
		await app.start()
		ada = (await Account.create({ data: { name: 'Ada' } }, M)).id
		eve = (await Account.create({ data: { name: 'Eve' } }, M)).id
		const loom = await Case.create({ data: { title: 'Loom' } }, M)
		const mill = await Case.create({ data: { title: 'Mill' } }, M)
		await Case.create({ data: { title: 'Kiln' } }, M)
		const reports = [
			[loom.id, true, ada, false],
			[loom.id, true, ada, false],
			[loom.id, false, eve, false],
			[loom.id, true, undefined, false],
			[loom.id, true, eve, true],
			[mill.id, true, eve, false],
		] as const
		for (const [id, open, reporter, hidden] of reports) {
			const data = {
				open,
				hidden,
				case: { connect: { id } },
				...(reporter && { reporter: { connect: { id: reporter } } }),
			}
			await Report.create({ data }, M)
		}
	})

	afterEach(async () => {
		await app.stop()
	})

	const counts = { title: true, openCount: true, reporterCount: true }
	const read = async (as: unknown, args: object = {}) =>
		query(
			'Case',
			'findMany',
			{ orderBy: { title: 'asc' }, select: counts, ...args },
			{ as },
		)

	it('reads how many rows its view keeps, 0 without one', async () => {
		// The hidden report is one the read rule hides from every caller but
		// Master; Eve's account, one Ada cannot read, is a `null` key as no
		// reporter is (D-421).
		expect(await read(asUser({ id: ada }))).toStrictEqual([
			{ title: 'Kiln', openCount: 0, reporterCount: 0 },
			{ title: 'Loom', openCount: 3, reporterCount: 2 },
			{ title: 'Mill', openCount: 1, reporterCount: 1 },
		])
		expect(await read(master)).toStrictEqual([
			{ title: 'Kiln', openCount: 0, reporterCount: 0 },
			{ title: 'Loom', openCount: 4, reporterCount: 3 },
			{ title: 'Mill', openCount: 1, reporterCount: 1 },
		])
		// Several fields count their tuples, `null` one value of each.
		const pairs = { select: { title: true, pairCount: true } }
		expect(await read(master, pairs)).toStrictEqual([
			{ title: 'Kiln', pairCount: 0 },
			{ title: 'Loom', pairCount: 4 },
			{ title: 'Mill', pairCount: 1 },
		])
	})

	it('types a number, read beside _count', async () => {
		expect(typed).toBeTypeOf('function')
		const as = asUser({ id: ada })
		const rows = await Case.findMany(
			{ select: { openCount: true, _count: true } },
			{ as },
		)
		expectTypeOf(rows.map((row) => row.openCount)).toEqualTypeOf<number[]>()
		// `_count` counts the relations, the counts apart.
		const loom = await Case.findFirst(
			{ where: { title: 'Loom' }, include: { openCount: true, _count: true } },
			{ as },
		)
		expect(loom?.openCount).toBe(3)
		expect(loom?._count).toStrictEqual({ reports: 4 })
		const plain = await Case.findFirst({ where: { title: 'Loom' } }, { as })
		expect(plain).not.toHaveProperty('openCount')
		// Read through a relation, too.
		const nested = await Report.findMany(
			{
				where: { case: { is: { title: 'Mill' } } },
				select: { case: { select: { openCount: true } } },
			},
			{ as },
		)
		expect(nested).toStrictEqual([{ case: { openCount: 1 } }])
	})

	it('filters on its number', async () => {
		const as = asUser({ id: ada })
		type Filter = NonNullable<
			NonNullable<Parameters<typeof Case.findMany>[0]>['where']
		>['openCount']
		const where = async (openCount: Filter) =>
			titles(
				await Case.findMany(
					{ where: { openCount }, orderBy: { title: 'asc' } },
					{ as },
				),
			)
		expect(await where(3)).toStrictEqual(['Loom'])
		expect(await where({ equals: 0 })).toStrictEqual(['Kiln'])
		expect(await where({ not: 0 })).toStrictEqual(['Loom', 'Mill'])
		expect(await where({ in: [0, 1] })).toStrictEqual(['Kiln', 'Mill'])
		expect(await where({ notIn: [0, 1] })).toStrictEqual(['Loom'])
		expect(await where({ gt: 0, lt: 3 })).toStrictEqual(['Mill'])
		expect(await where({ gte: 1, lte: 3 })).toStrictEqual(['Loom', 'Mill'])
		// The distinct keys, as the caller reads them.
		const twice = { reporterCount: { gte: 2 } }
		expect(titles(await Case.findMany({ where: twice }, { as }))).toStrictEqual(
			['Loom'],
		)
		expect(await Case.count({ where: { openCount: { gt: 0 } } }, { as })).toBe(
			2,
		)
	})

	it('sorts by its number', async () => {
		const as = asUser({ id: ada })
		const sorted = async (openCount: 'asc' | 'desc') =>
			titles(
				await Case.findMany(
					{ orderBy: [{ openCount }, { title: 'asc' }] },
					{ as },
				),
			)
		expect(await sorted('asc')).toStrictEqual(['Kiln', 'Mill', 'Loom'])
		expect(await sorted('desc')).toStrictEqual(['Loom', 'Mill', 'Kiln'])
		const byReporters = await Case.findMany(
			{ orderBy: [{ reporterCount: 'desc' }, { title: 'asc' }] },
			M,
		)
		expect(titles(byReporters)).toStrictEqual(['Loom', 'Mill', 'Kiln'])
		// An exists sorts on whether, not how many: Loom's three open reports
		// and Mill's one tie, ordered by title.
		const byOpen = await Case.findMany(
			{ orderBy: [{ hasOpen: 'asc' }, { title: 'asc' }] },
			{ as },
		)
		expect(titles(byOpen)).toStrictEqual(['Kiln', 'Loom', 'Mill'])
	})

	it('refuses what is no integer, a shape, _count and a write', async () => {
		const as = asUser({ id: ada })
		await expect(read(as, { where: { openCount: null } })).rejects.toThrow(
			'where.openCount must be an integer.',
		)
		await expect(
			read(as, { where: { openCount: { not: null } } }),
		).rejects.toThrow('where.openCount.not must be an integer.')
		await expect(
			read(as, { where: { openCount: { in: [1.5] } } }),
		).rejects.toThrow('where.openCount.in.0 must be an integer.')
		await expect(
			read(as, { where: { openCount: { some: {} } } }),
		).rejects.toThrow("Unknown key 'where.openCount.some' on Case.")
		await expect(
			read(as, { orderBy: { openCount: { sort: 'asc', nulls: 'last' } } }),
		).rejects.toThrow("orderBy.openCount must be 'asc' or 'desc'.")
		await expect(
			read(as, { select: { openCount: { select: { id: true } } } }),
		).rejects.toThrow('select.openCount must be a boolean.')
		await expect(
			read(as, { select: { _count: { select: { openCount: true } } } }),
		).rejects.toThrow('select._count.select.openCount')
		await expect(
			query(
				'Case',
				'create',
				{ data: { title: 'Kiln', openCount: 2 } },
				{ as },
			),
		).rejects.toThrow("Unknown key 'data.openCount' on Case.")
	})
})

/** Starts an application whose `Story.votes` counts with `options`. */
const start = async (
	options: object,
	ruled: 'rule' | 'none' = 'none',
): Promise<void> => {
	const Story = defineModel({
		name: 'Story',
		fields: (f) => ({
			votes: f.many(() => Vote, { inverse: 'story' }),
			tally: f.count(() => Vote, {
				from: 'votes',
				...options,
			}) as FieldShape,
		}),
	})
	Reflect.apply(Reflect.get(Story, 'with'), Story, [
		{ relations: { tally: { where: () => true } } },
	])
	const Vote = defineModel({
		name: 'Vote',
		fields: (f) => ({
			score: f.number({ integer: true }),
			tags: f.string({ list: true }),
			voter:
				ruled === 'rule'
					? f.string().with({ access: { read: () => false } })
					: f.string(),
			story: f.one(() => Story),
		}),
	})
	const started = defineApp({ database: memory(), models: [Story, Vote] })
	await started.start()
	await started.stop()
}

describe('the start of a count', () => {
	it('takes distinct fields a group takes, each once and readable', async () => {
		await expect(
			start({ distinct: ['score', 'story', 'id'] }),
		).resolves.toBeUndefined()
		await expect(start({ from: undefined })).rejects.toThrow(
			'Story.tally: a count names its many with from.',
		)
		await expect(start({ readRule: false })).rejects.toThrow(
			"Story.tally: readRule is an exists' option; a count counts the rows its target's read rule keeps.",
		)
		await expect(start({ distinct: [] })).rejects.toThrow(
			'Story.tally.distinct must be a non-empty list of fields.',
		)
		await expect(start({ distinct: [1] })).rejects.toThrow(
			'Story.tally.distinct.0 must be a field.',
		)
		await expect(start({ distinct: ['score', 'score'] })).rejects.toThrow(
			'Story.tally.distinct.1 repeats score.',
		)
		await expect(start({ distinct: ['tags'] })).rejects.toThrow(
			'Story.tally.distinct.0 is a list, which cannot be counted.',
		)
		await expect(start({ distinct: ['missing'] })).rejects.toThrow(
			"Unknown key 'Story.tally.distinct.0' on Vote.",
		)
		await expect(start({ distinct: ['voter'] }, 'rule')).rejects.toThrow(
			'Story.tally.distinct.0: Vote.voter has a read rule, so the count cannot tell its values apart.',
		)
	})
})
