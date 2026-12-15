// `_first` and `_last` in the contract (D-449): the value of the first and
// the last row in `orderWithin`'s order, ties by id, `null` included, in an
// aggregate or each group, sorted and filtered as `_min`.
import type { Adapter, Identity } from 'ultimabase'
import { defineModel, master } from 'ultimabase'
import { beforeEach, describe, expect, it } from 'vitest'
import { started } from './suite.ts'

const M: { readonly as: Identity } = { as: master }

const Daily = defineModel({
	name: 'Daily',
	fields: (f) => ({
		day: f.date(),
		users: f.number({ integer: true, optional: true }),
		price: f.decimal({ precision: 8, scale: 2, optional: true }),
		at: f.dateTime({ optional: true }),
		open: f.boolean({ optional: true }),
	}),
})

export function firsts(create: () => Adapter): void {
	describe('firsts and lasts', () => {
		started(create, [Daily])

		beforeEach(async () => {
			await Daily.createMany(
				{
					data: [
						{ day: '2026-01-07', users: 12, price: '3.30' },
						{ day: '2026-01-05', users: 10, price: '1.10', open: true },
						{ day: '2026-01-06', at: new Date('2026-01-06T10:00:00Z') },
						{ day: '2026-01-13', users: 25 },
						{ day: '2026-01-12', users: 20, open: false },
					],
				},
				M,
			)
		})

		it('reads the first and last row of each group in its order', async () => {
			const weeks = await Daily.groupBy(
				{
					by: ['day'],
					truncate: { day: 'week' },
					_first: { users: true, open: true },
					_last: { users: true, price: true },
					orderWithin: { day: 'asc' },
				},
				M,
			)
			expect(weeks).toStrictEqual([
				{
					day: '2026-01-05',
					_first: { users: 10, open: true },
					_last: { users: 12, price: '3.30' },
				},
				{
					day: '2026-01-12',
					_first: { users: 20, open: false },
					_last: { users: 25, price: null },
				},
			])
			const backwards = await Daily.groupBy(
				{
					by: ['day'],
					truncate: { day: 'week' },
					_first: { users: true },
					orderWithin: { day: 'desc' },
				},
				M,
			)
			expect(backwards.map(({ _first }) => _first.users)).toStrictEqual([
				12, 25,
			])
		})

		it('keeps a row without a value, and its nulls where asked', async () => {
			const { _first, _last } = await Daily.aggregate(
				{
					_first: { users: true, at: true },
					_last: { day: true },
					orderWithin: { users: { sort: 'asc', nulls: 'first' } },
				},
				M,
			)
			expect([_first, _last]).toStrictEqual([
				{ users: null, at: new Date('2026-01-06T10:00:00Z') },
				{ day: '2026-01-13' },
			])
			const { _last: last } = await Daily.aggregate(
				{ _last: { users: true }, orderWithin: { users: 'asc' } },
				M,
			)
			expect(last.users).toBeNull()
			const none = await Daily.aggregate(
				{
					where: { day: { lt: '2000-01-01' } },
					_first: { users: true },
					orderWithin: { day: 'asc' },
				},
				M,
			)
			expect(none).toStrictEqual({ _first: { users: null } })
		})

		it('breaks ties by id', async () => {
			await Daily.deleteMany({}, M)
			const ids = []
			for (const users of [1, 2, 3]) {
				ids.push(
					(await Daily.create({ data: { day: '2026-02-02', users } }, M)).id,
				)
			}
			const sorted = ids.toSorted()
			const { _first, _last } = await Daily.aggregate(
				{
					_first: { id: true },
					_last: { id: true },
					orderWithin: { day: 'desc' },
				},
				M,
			)
			expect([_first.id, _last.id]).toStrictEqual([sorted[0], sorted[2]])
		})

		it('sorts and keeps groups by their first and last values', async () => {
			const groups = await Daily.groupBy(
				{
					by: ['day'],
					truncate: { day: 'week' },
					having: { users: { _last: { gte: 20 } } },
					orderWithin: { day: 'asc' },
					_count: true,
				},
				M,
			)
			expect(groups).toStrictEqual([{ day: '2026-01-12', _count: 2 }])
			const late = await Daily.groupBy(
				{
					by: ['day'],
					truncate: { day: 'week' },
					having: { day: { _first: { gte: '2026-01-06' } } },
					orderWithin: { day: 'asc' },
				},
				M,
			)
			expect(late).toStrictEqual([{ day: '2026-01-12' }])
			// An id compares as its string, as in a `where`: one that is no
			// UUID is a value no row has, not a database error.
			const [first] = await Daily.findMany(
				{ where: { day: '2026-01-05' }, select: { id: true } },
				M,
			)
			const opened = await Daily.groupBy(
				{
					by: ['day'],
					truncate: { day: 'week' },
					having: {
						id: { _first: { equals: first?.id } },
						NOT: [{ id: { _last: { equals: 'none' } } }],
					},
					orderWithin: { day: 'asc' },
				},
				M,
			)
			expect(opened).toStrictEqual([{ day: '2026-01-05' }])
			const sorted = await Daily.groupBy(
				{
					by: ['day'],
					truncate: { day: 'week' },
					orderBy: { _first: { users: 'desc' } },
					orderWithin: { day: 'asc' },
				},
				M,
			)
			expect(sorted.map((group) => group.day)).toStrictEqual([
				'2026-01-12',
				'2026-01-05',
			])
		})
	})
}
