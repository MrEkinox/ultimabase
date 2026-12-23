// An aggregate field in the contract (D-440): the maximum, minimum, sum or
// average of a field of the rows its view keeps, as the caller reads them,
// `null` without one; read, filtered and sorted, at the root and through a
// relation. With `readRule: false`, a count or an aggregate reads past the
// target's read rule.
import type { Adapter, Identity } from 'ultimabase'
import { allow, defineModel, master } from 'ultimabase'
import { beforeEach, describe, expect, it } from 'vitest'
import { started } from './suite.ts'

const M: { readonly as: Identity } = { as: master }
const anonymous: Identity = { kind: 'anonymous' }

const Shop = defineModel({
	name: 'Shop',
	fields: (f) => ({
		name: f.string({ unique: true }),
		sales: f.many(() => Sale, { inverse: 'shop' }),
		units: f.sum(() => Sale, { from: 'sales', field: 'units' }),
		meanUnits: f.avg(() => Sale, { from: 'sales', field: 'units' }),
		revenue: f.sum(() => Sale, { from: 'sales', field: 'price' }),
		meanPrice: f.avg(() => Sale, { from: 'sales', field: 'price' }),
		cheapest: f.min(() => Sale, { from: 'sales', field: 'price' }),
		lastSold: f.max(() => Sale, { from: 'sales', field: 'soldAt' }),
		firstDay: f.min(() => Sale, { from: 'sales', field: 'day' }),
		lastCreated: f.max(() => Sale, { from: 'sales', field: 'createdAt' }),
		grade: f.max(() => Sale, { from: 'sales', field: 'grade' }),
		lastSale: f.max(() => Sale, { from: 'sales', field: 'id' }),
		paidUnits: f.sum(() => Sale, { from: 'sales', field: 'units' }),
		allUnits: f.sum(() => Sale, {
			from: 'sales',
			field: 'units',
			readRule: false,
		}),
		allCount: f.count(() => Sale, { from: 'sales', readRule: false }),
	}),
}).with({
	access: allow.public,
	relations: {
		paidUnits: { where: ({ where }) => where({ paid: true }) },
	},
})

const Sale = defineModel({
	name: 'Sale',
	fields: (f) => ({
		paid: f.boolean({ default: false }),
		hidden: f.boolean({ default: false }),
		units: f.number({ integer: true, optional: true }),
		price: f.decimal({ precision: 8, scale: 2 }),
		soldAt: f.dateTime(),
		day: f.date(),
		grade: f.enumOf(['a', 'b', 'c']),
		shop: f.one(() => Shop),
	}),
}).with({ access: { read: ({ where }) => where({ hidden: false }) } })

const at = (day: number) => new Date(Date.UTC(2026, 2, day, 12))

const read = async (as: Identity) =>
	Shop.findMany(
		{
			orderBy: { name: 'asc' },
			select: {
				name: true,
				units: true,
				meanUnits: true,
				revenue: true,
				meanPrice: true,
				cheapest: true,
				lastSold: true,
				firstDay: true,
				grade: true,
				paidUnits: true,
				allUnits: true,
				allCount: true,
			},
		},
		{ as },
	)

const sale = (
	units: number | null,
	price: string,
	day: number,
	grade: 'a' | 'b' | 'c',
	more: { paid?: boolean; hidden?: boolean } = {},
) => {
	const soldAt = at(day)
	const date = `2026-03-${String(day).padStart(2, '0')}`
	return { units, price, soldAt, day: date, grade, ...more }
}

const names = async (args: object, as: Identity = anonymous) =>
	(await Shop.findMany({ orderBy: { name: 'asc' }, ...args }, { as })).map(
		(row) => row.name,
	)

const by = (orderBy: object) => names({ orderBy })

export function aggregateFields(create: () => Adapter): void {
	describe('aggregate fields', () => {
		started(create, [Shop, Sale])

		beforeEach(async () => {
			const sales = {
				Ada: [
					sale(3, '1.10', 4, 'b', { paid: true }),
					sale(1, '2.25', 9, 'a'),
					sale(null, '0.65', 2, 'a', { paid: true }),
					sale(10, '0.05', 20, 'c', { hidden: true }),
				],
				Bob: [sale(2, '10.00', 1, 'c', { paid: true })],
				Cy: [],
				Dee: [sale(5, '3.00', 7, 'b', { hidden: true })],
			}
			for (const [name, list] of Object.entries(sales)) {
				await Shop.create({ data: { name, sales: { create: list } } }, M)
			}
		})

		it('reads each value of the rows the caller reads, null without one', async () => {
			const empty = {
				units: null,
				meanUnits: null,
				revenue: null,
				meanPrice: null,
				cheapest: null,
				lastSold: null,
				firstDay: null,
				grade: null,
				paidUnits: null,
			}
			const rows = await read(anonymous)
			// An average of decimals is a number, its digits the database's.
			const meanPrice = rows[0]?.meanPrice
			expect(meanPrice).toBeCloseTo(1.3333, 4)
			expect(rows).toEqual([
				{
					name: 'Ada',
					units: 4,
					meanUnits: 2,
					revenue: '4.00',
					meanPrice,
					cheapest: '0.65',
					lastSold: at(9),
					firstDay: '2026-03-02',
					grade: 'b',
					paidUnits: 3,
					allUnits: 14,
					allCount: 4,
				},
				{
					name: 'Bob',
					units: 2,
					meanUnits: 2,
					revenue: '10.00',
					meanPrice: 10,
					cheapest: '10.00',
					lastSold: at(1),
					firstDay: '2026-03-01',
					grade: 'c',
					paidUnits: 2,
					allUnits: 2,
					allCount: 1,
				},
				{ name: 'Cy', ...empty, allUnits: null, allCount: 0 },
				{ name: 'Dee', ...empty, allUnits: 5, allCount: 1 },
			])
			const [ada] = await read(master)
			expect(ada).toMatchObject({ units: 14, revenue: '4.05', grade: 'c' })
			const created = await Shop.findFirst(
				{ where: { name: 'Ada' }, select: { lastCreated: true } },
				M,
			)
			expect(created?.lastCreated).toBeInstanceOf(Date)
		})

		it('filters on the value, null included', async () => {
			expect(await names({ where: { units: null } })).toEqual(['Cy', 'Dee'])
			expect(await names({ where: { units: { not: null, lt: 4 } } })).toEqual([
				'Bob',
			])
			expect(await names({ where: { revenue: { gte: '4.00' } } })).toEqual([
				'Ada',
				'Bob',
			])
			expect(await names({ where: { meanUnits: 2 } })).toEqual(['Ada', 'Bob'])
			expect(await names({ where: { lastSold: { gt: at(3) } } })).toEqual([
				'Ada',
			])
			expect(
				await names({ where: { firstDay: { lte: '2026-03-01' } } }),
			).toEqual(['Bob'])
			expect(await names({ where: { grade: { in: ['b'] } } })).toEqual(['Ada'])
			expect(await names({ where: { allUnits: { gt: 4 } } })).toEqual([
				'Ada',
				'Dee',
			])
			expect(await names({ where: { allCount: 1 } })).toEqual(['Bob', 'Dee'])
		})

		it('compares a sum and an average as the numbers a read shows', async () => {
			expect(await names({ where: { units: { gt: 3.5 } } })).toEqual(['Ada'])
			expect(await names({ where: { units: { lt: 1e30 } } })).toEqual([
				'Ada',
				'Bob',
			])
			const [ada] = await read(anonymous)
			const meanPrice = Number(ada?.meanPrice)
			expect(await names({ where: { meanPrice } })).toEqual(['Ada'])
			expect(await names({ where: { meanPrice: { gte: meanPrice } } })).toEqual(
				['Ada', 'Bob'],
			)
		})

		it('sorts by the value, its nulls first or last', async () => {
			expect(await by([{ units: 'asc' }, { name: 'asc' }])).toEqual([
				'Bob',
				'Ada',
				'Cy',
				'Dee',
			])
			expect(
				await by([{ units: { sort: 'asc', nulls: 'first' } }, { name: 'asc' }]),
			).toEqual(['Cy', 'Dee', 'Bob', 'Ada'])
			expect(
				await by([
					{ revenue: { sort: 'desc', nulls: 'last' } },
					{ name: 'desc' },
				]),
			).toEqual(['Bob', 'Ada', 'Dee', 'Cy'])
			expect(
				await by([
					{ lastSold: { sort: 'desc', nulls: 'last' } },
					{ name: 'asc' },
				]),
			).toEqual(['Ada', 'Bob', 'Cy', 'Dee'])
		})

		it('pages exactly from a cursor through an aggregate sort', async () => {
			const orderBy = [
				{ revenue: { sort: 'desc', nulls: 'last' } },
				{ name: 'asc' },
			] as const
			const rows = await Shop.findMany({ orderBy }, { as: anonymous })
			const all = rows.map((row) => row.name)
			for (const [index, row] of rows.entries()) {
				const cursor = { id: row.id }
				const after = await names({ orderBy, cursor, take: 2 })
				expect(after).toEqual(all.slice(index, index + 2))
			}
		})

		it('reads, filters and sorts the maximum of the ids', async () => {
			const sales = await Sale.findMany(
				{ select: { id: true, shop: { select: { name: true } } } },
				{ as: anonymous },
			)
			const newest = (name: string) =>
				sales
					.filter((each) => each.shop?.name === name)
					.map((each) => each.id)
					.toSorted()
					.at(-1) ?? null
			const rows = await Shop.findMany(
				{ orderBy: { name: 'asc' }, select: { name: true, lastSale: true } },
				{ as: anonymous },
			)
			const shops = ['Ada', 'Bob', 'Cy', 'Dee']
			expect(rows).toEqual(
				shops.map((name) => ({ name, lastSale: newest(name) })),
			)
			const ada = newest('Ada') ?? ''
			// An id compares as its text: a value no id has matches none.
			const lastSale = { in: [ada, 'none'] }
			expect(await names({ where: { lastSale } })).toEqual(['Ada'])
			expect(await names({ where: { lastSale: { not: null } } })).toEqual([
				'Ada',
				'Bob',
			])
			expect(
				await by([
					{ lastSale: { sort: 'desc', nulls: 'last' } },
					{ name: 'asc' },
				]),
			).toEqual(['Bob', 'Ada', 'Cy', 'Dee'])
		})

		it('reads, filters and sorts through a relation', async () => {
			const sales = await Sale.findMany(
				{
					where: { shop: { is: { lastSold: { gte: at(1) } } } },
					orderBy: [{ shop: { revenue: 'desc' } }, { price: 'asc' }],
					select: { price: true, shop: { select: { revenue: true } } },
				},
				{ as: anonymous },
			)
			expect(sales).toEqual([
				{ price: '10.00', shop: { revenue: '10.00' } },
				{ price: '0.65', shop: { revenue: '4.00' } },
				{ price: '1.10', shop: { revenue: '4.00' } },
				{ price: '2.25', shop: { revenue: '4.00' } },
			])
		})
	})
}
