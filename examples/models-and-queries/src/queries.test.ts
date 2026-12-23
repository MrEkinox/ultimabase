// Reads and writes the catalog from server code, as Master, each test on a
// new in-memory database holding four products. Its short regions are shown
// on the page (D-282).
import { testApplication } from '@ultimabase/testing'
import { asMaster, PublicError } from 'ultimabase'
import { beforeEach, expect, it } from 'vitest'
import { app } from './app.ts'
import { Product } from './models.ts'
import { lowStock } from './stock.ts'

testApplication(app)

beforeEach(async () => {
	// One write of every row, which returns { count: 4 }.
	await Product.createMany(
		{
			data: [
				{
					name: 'Desk lamp',
					sku: 'LMP-001',
					price: '39.90',
					stock: 5,
					status: 'published',
					keywords: ['light', 'office'],
					releasedOn: '2026-03-01',
				},
				{
					name: 'Floor lamp',
					sku: 'LMP-002',
					price: '89.00',
					status: 'published',
					keywords: ['light'],
					releasedOn: '2026-05-10',
				},
				{
					name: 'Mug',
					sku: 'MUG-001',
					price: '12.00',
					stock: 40,
					keywords: ['kitchen'],
				},
				{
					name: 'Teapot',
					sku: 'TEA-001',
					price: '24.50',
					stock: 12,
					status: 'archived',
					keywords: ['kitchen'],
				},
			],
		},
		asMaster,
	)
})

it('reports the products low in stock', async () => {
	expect(await lowStock()).toEqual([
		{ name: 'Floor lamp', stock: 0 },
		{ name: 'Desk lamp', stock: 5 },
	])
})

it('filters with operators', async () => {
	//#region where
	const published = await Product.findMany(
		{
			where: { status: 'published', price: { lt: '50.00' } },
			select: { name: true },
		},
		asMaster,
	)
	expect(published).toEqual([{ name: 'Desk lamp' }])
	//#endregion
	//#region where-string
	const filtered = await Product.findMany(
		{
			where: {
				name: { contains: 'LAMP', mode: 'insensitive' },
				releasedOn: { gte: '2026-04-01' },
			},
			select: { name: true },
		},
		asMaster,
	)
	expect(filtered).toEqual([{ name: 'Floor lamp' }])
	//#endregion
	//#region where-list
	// A list: has, hasSome, hasEvery, isEmpty.
	const kitchen = await Product.findMany(
		{
			where: { keywords: { has: 'kitchen' }, stock: { gt: 20 } },
			select: { name: true },
		},
		asMaster,
	)
	expect(kitchen).toEqual([{ name: 'Mug' }])
	//#endregion
	//#region where-logic
	// AND, OR and NOT combine filters; null matches a missing value.
	const either = await Product.findMany(
		{
			where: {
				OR: [{ stock: 0 }, { releasedOn: null }],
				NOT: { status: 'archived' },
			},
			select: { name: true },
		},
		asMaster,
	)
	expect(either).toEqual([{ name: 'Floor lamp' }, { name: 'Mug' }])
	//#endregion
})

it('sorts and pages', async () => {
	//#region order
	const cheapest = await Product.findMany(
		{ orderBy: { price: 'asc' }, skip: 1, take: 2, select: { name: true } },
		asMaster,
	)
	expect(cheapest).toEqual([{ name: 'Teapot' }, { name: 'Desk lamp' }])
	//#endregion
	//#region order-nulls
	const byRelease = await Product.findMany(
		{ orderBy: { releasedOn: { sort: 'desc', nulls: 'last' } } },
		asMaster,
	)
	expect(byRelease.map((product) => product.name)).toEqual([
		'Floor lamp',
		'Desk lamp',
		'Mug',
		'Teapot',
	])
	//#endregion
	//#region cursor
	const first = await Product.findMany(
		{ orderBy: { name: 'asc' }, take: 2 },
		asMaster,
	)
	const last = first.at(-1)
	if (last === undefined) throw new Error('The first page is empty.')
	//#endregion
	//#region cursor-next
	// The next page starts after the last row of this one.
	const next = await Product.findMany(
		{
			orderBy: { name: 'asc' },
			cursor: { id: last.id },
			skip: 1,
			take: 2,
			select: { name: true },
		},
		asMaster,
	)
	expect(next).toEqual([{ name: 'Mug' }, { name: 'Teapot' }])
	//#endregion
})

it('finds one row', async () => {
	//#region unique
	const mug = await Product.findUnique({ where: { sku: 'MUG-001' } }, asMaster)
	expect(mug?.price).toBe('12.00')
	//#endregion
	//#region unique-index
	// A unique index's fields together find a row too.
	const lamp = await Product.findUnique(
		{ where: { name: 'Desk lamp', releasedOn: '2026-03-01' } },
		asMaster,
	)
	expect(lamp?.sku).toBe('LMP-001')
	//#endregion
	//#region find-first
	expect(await Product.findFirst({ where: { stock: 99 } }, asMaster)).toBeNull()
	await expect(
		Product.findUniqueOrThrow({ where: { sku: 'CUP-001' } }, asMaster),
	).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'No Product matches.' })
	//#endregion
})

it('returns the fields it is asked for', async () => {
	//#region select
	const rows = await Product.findMany(
		{ where: { status: 'published' }, select: { name: true, price: true } },
		asMaster,
	)
	expect(rows).toEqual([
		{ name: 'Desk lamp', price: '39.90' },
		{ name: 'Floor lamp', price: '89.00' },
	])
	//#endregion
	//#region omit
	const mug = await Product.findUniqueOrThrow(
		{ where: { sku: 'MUG-001' }, omit: { specs: true, keywords: true } },
		asMaster,
	)
	expect(mug).not.toHaveProperty('specs')
	//#endregion
})

it('searches the text fields', async () => {
	//#region search
	// Words, "quoted phrases", `or`, and -word to leave one out.
	const lamps = await Product.findMany(
		{
			where: { _search: 'lamp -floor' },
			orderBy: { _relevance: 'desc' },
			select: { name: true },
		},
		asMaster,
	)
	expect(lamps).toEqual([{ name: 'Desk lamp' }])
	//#endregion
})

it('counts and aggregates', async () => {
	//#region count
	expect(await Product.count({ where: { stock: { gt: 0 } } }, asMaster)).toBe(3)
	// Reads at most one row, rather than counting them all.
	expect(await Product.exists({ where: { stock: { gt: 20 } } }, asMaster)).toBe(
		true,
	)
	//#endregion
	//#region aggregate
	const totals = await Product.aggregate(
		{ _count: true, _sum: { stock: true, price: true } },
		asMaster,
	)
	// A decimal's sum is a decimal string.
	expect(totals).toEqual({ _count: 4, _sum: { stock: 57, price: '165.40' } })
	//#endregion
	//#region aggregate-range
	const range = await Product.aggregate(
		{ _min: { price: true }, _max: { releasedOn: true } },
		asMaster,
	)
	expect(range).toEqual({
		_min: { price: '12.00' },
		_max: { releasedOn: '2026-05-10' },
	})
	//#endregion
	//#region group-by
	const byStatus = await Product.groupBy(
		{
			by: ['status'],
			_count: true,
			_sum: { stock: true },
			having: { stock: { _sum: { gt: 0 } } },
			orderBy: { status: 'asc' },
		},
		asMaster,
	)
	//#endregion
	//#region group-by-rows
	expect(byStatus).toEqual([
		{ status: 'archived', _count: 1, _sum: { stock: 12 } },
		{ status: 'draft', _count: 1, _sum: { stock: 40 } },
		{ status: 'published', _count: 2, _sum: { stock: 5 } },
	])
	//#endregion
	//#region group-by-truncate
	// The products released each month; a month is its first day.
	const months = await Product.groupBy(
		{
			by: ['releasedOn'],
			truncate: { releasedOn: 'month' },
			_count: true,
			orderBy: { releasedOn: 'asc' },
		},
		asMaster,
	)
	//#endregion
	//#region group-by-truncate-rows
	expect(months).toEqual([
		{ releasedOn: '2026-03-01', _count: 1 },
		{ releasedOn: '2026-05-01', _count: 1 },
		{ releasedOn: null, _count: 2 },
	])
	//#endregion
	//#region group-by-time-zone
	// The products created each day, as days run in Paris.
	const days = await Product.groupBy(
		{
			by: ['createdAt'],
			truncate: { createdAt: 'day' },
			timeZone: 'Europe/Paris',
			_count: true,
		},
		asMaster,
	)
	// One group, keyed by a Date: today's midnight in Paris.
	expect(days).toMatchObject([{ _count: 4 }])
	//#endregion
	//#region first-last
	// The first and the last product released, of each status.
	const releases = await Product.groupBy(
		{
			by: ['status'],
			_first: { name: true },
			_last: { name: true },
			orderWithin: { releasedOn: { sort: 'asc', nulls: 'last' } },
			having: { releasedOn: { _first: { not: null } } },
		},
		asMaster,
	)
	//#endregion
	//#region first-last-rows
	expect(releases).toEqual([
		{
			status: 'published',
			_first: { name: 'Desk lamp' },
			_last: { name: 'Floor lamp' },
		},
	])
	//#endregion
	//#region distinct
	// The first row of each status, in the read's order.
	const priciest = await Product.findMany(
		{
			distinct: ['status'],
			orderBy: { price: 'desc' },
			select: { status: true, name: true },
		},
		asMaster,
	)
	//#endregion
	//#region distinct-rows
	expect(priciest).toEqual([
		{ status: 'published', name: 'Floor lamp' },
		{ status: 'archived', name: 'Teapot' },
		{ status: 'draft', name: 'Mug' },
	])
	//#endregion
	//#region distinct-count
	// As many as findMany keeps: one per status.
	expect(await Product.count({ distinct: ['status'] }, asMaster)).toBe(3)
	//#endregion
})

it('writes many rows at once', async () => {
	//#region create-many
	const { count: created } = await Product.createMany(
		{
			data: [
				{ name: 'Bowl', sku: 'BWL-001', price: '6.00' },
				{ name: 'Plate', sku: 'PLT-001', price: '5.00' },
			],
		},
		asMaster,
	)
	expect(created).toBe(2)
	//#endregion
	//#region update-many
	const { count } = await Product.updateMany(
		{
			where: { keywords: { has: 'light' } },
			data: { stock: { increment: 10 } },
		},
		asMaster,
	)
	expect(count).toBe(2)
	//#endregion
	//#region delete-many
	const archived = await Product.deleteMany(
		{ where: { status: 'archived' } },
		asMaster,
	)
	expect(archived.count).toBe(1)
	//#endregion
	//#region upsert
	// Updates the row the unique `where` finds, or creates it.
	const cup = await Product.upsert(
		{
			where: { sku: 'CUP-001' },
			create: { name: 'Cup', sku: 'CUP-001', price: '8.00' },
			update: { stock: { increment: 1 } },
		},
		asMaster,
	)
	expect(cup.stock).toBe(0)
	//#endregion
	//#region find-or-create
	// Creates the row, or returns the one it finds as it is.
	const data = { name: 'Cup', sku: 'CUP-001', price: '9.00' }
	const same = await Product.upsert(
		{ where: { sku: data.sku }, create: data, update: {} },
		asMaster,
	)
	expect(same).toEqual(cup)
	//#endregion
	//#region update-nothing
	// A form nobody changed: the row keeps its `updatedAt`.
	const unchanged = await Product.update(
		{ where: { sku: 'CUP-001' }, data: {} },
		asMaster,
	)
	expect(unchanged.updatedAt).toEqual(cup.updatedAt)
	//#endregion
})

it('returns the rows a bulk write touched', async () => {
	//#region return-rows
	const rows = await Product.updateManyAndReturn(
		{ where: { keywords: { has: 'kitchen' } }, data: { stock: 1 } },
		asMaster,
	)
	expect(rows.map(({ name }) => name)).toEqual(['Mug', 'Teapot'])
	//#endregion
})

it('updates a row only while it matches the filters next to its target', async () => {
	//#region if-matches
	// Unpublishes the lamp only while it is published: of two such updates
	// at once, the second finds no row.
	const where = { sku: 'LMP-001', status: 'published' } as const
	await Product.update({ where, data: { status: 'draft' } }, asMaster)
	await expect(
		Product.update({ where, data: { status: 'draft' } }, asMaster),
	).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'No Product matches.' })
	//#endregion
	const lamp = await Product.findUnique({ where: { sku: 'LMP-001' } }, asMaster)
	expect(lamp?.status).toBe('draft')
})

it('reads the row a concurrent create took', async () => {
	const data = { name: 'Cup', sku: 'CUP-001', price: '8.00' }
	const first = await Product.create({ data }, asMaster)
	//#region create-or-read
	// A concurrent create took the SKU first: read its row.
	const cup = await Product.create({ data }, asMaster).catch(
		(error: unknown) => {
			const taken =
				error instanceof PublicError && error.code === 'UNIQUE_VIOLATION'
			if (!taken) throw error
			return Product.findUniqueOrThrow({ where: { sku: data.sku } }, asMaster)
		},
	)
	//#endregion
	expect(cup.id).toBe(first.id)
})

it('updates a row only if no concurrent delete took it', async () => {
	await Product.delete({ where: { sku: 'LMP-001' } }, asMaster)
	//#region if-present
	// The lamp a concurrent write deleted: [] where update throws NOT_FOUND.
	const [lamp] = await Product.updateManyAndReturn(
		{ where: { sku: 'LMP-001' }, data: { stock: 0 } },
		asMaster,
	)
	expect(lamp).toBeUndefined()
	//#endregion
})
