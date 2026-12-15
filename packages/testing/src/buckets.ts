// Groups by the start of a unit in the contract (D-448): a day by the
// calendar alone, an instant by the calendar of a time zone, across its clock
// changes as PostgreSQL's `date_trunc` gives them.
import type { Adapter, Identity } from 'ultimabase'
import { defineModel, master } from 'ultimabase'
import { describe, expect, it } from 'vitest'
import { started } from './suite.ts'

const M: { readonly as: Identity } = { as: master }

const Tick = defineModel({
	name: 'Tick',
	fields: (f) => ({
		day: f.date({ optional: true }),
		at: f.dateTime({ optional: true }),
		zone: f.string({ optional: true }),
	}),
})

const instant = (text: string): Date => new Date(text)

/** The hours of a zone's ticks, in the calendar of that zone. */
const hours = async (zone: string): Promise<(string | undefined)[]> =>
	(
		await Tick.groupBy(
			{ by: ['at'], truncate: { at: 'hour' }, timeZone: zone, where: { zone } },
			M,
		)
	).map(({ at }) => at?.toISOString())

export function buckets(create: () => Adapter): void {
	describe('buckets', () => {
		started(create, [Tick])

		it('groups days by their week, from Monday, month, quarter and year', async () => {
			const days = ['2025-12-29', '2026-01-01', '2026-01-04', '2026-01-05']
			await Tick.createMany(
				{ data: [...days, '2026-05-17', null].map((day) => ({ day })) },
				M,
			)
			const by = async (unit: 'day' | 'week' | 'month' | 'quarter' | 'year') =>
				(
					await Tick.groupBy(
						{ by: ['day'], truncate: { day: unit }, _count: true },
						M,
					)
				).map(({ day, _count }) => [day, _count])
			expect(await by('week')).toStrictEqual([
				['2025-12-29', 3],
				['2026-01-05', 1],
				['2026-05-11', 1],
				[null, 1],
			])
			expect(await by('month')).toStrictEqual([
				['2025-12-01', 1],
				['2026-01-01', 3],
				['2026-05-01', 1],
				[null, 1],
			])
			expect(await by('quarter')).toStrictEqual([
				['2025-10-01', 1],
				['2026-01-01', 3],
				['2026-04-01', 1],
				[null, 1],
			])
			expect(await by('year')).toStrictEqual([
				['2025-01-01', 1],
				['2026-01-01', 4],
				[null, 1],
			])
			expect((await by('day')).length).toBe(6)
			const kept = await Tick.groupBy(
				{
					by: ['day'],
					truncate: { day: 'month' },
					having: { day: { gte: '2026-01-01' } },
					orderBy: { day: 'desc' },
					_count: true,
				},
				M,
			)
			expect(kept).toStrictEqual([
				{ day: '2026-05-01', _count: 1 },
				{ day: '2026-01-01', _count: 3 },
			])
		})

		it('groups instants by the days and hours of a time zone', async () => {
			// Paris leaves summer time on 2026-10-25 at 03:00, back to 02:00.
			const ats = [
				'2026-10-24T22:30:00Z', // 00:30 on the 25th
				'2026-10-25T00:30:15.250Z', // the first 02:30:15
				'2026-10-25T01:30:00Z', // the second 02:30
				'2026-10-25T22:59:00Z', // 23:59 on the 25th
				'2026-10-25T23:00:00Z', // midnight on the 26th
			]
			await Tick.createMany({ data: ats.map((at) => ({ at: instant(at) })) }, M)
			await Tick.create({ data: {} }, M)
			const by = async (
				unit: 'hour' | 'day' | 'week' | 'month',
				timeZone: string,
			) =>
				(
					await Tick.groupBy(
						{ by: ['at'], truncate: { at: unit }, timeZone, _count: true },
						M,
					)
				).map(({ at, _count }) => [at?.toISOString() ?? null, _count])
			expect(await by('day', 'Europe/Paris')).toStrictEqual([
				['2026-10-24T22:00:00.000Z', 4],
				['2026-10-25T23:00:00.000Z', 1],
				[null, 1],
			])
			expect(await by('day', 'UTC')).toStrictEqual([
				['2026-10-24T00:00:00.000Z', 1],
				['2026-10-25T00:00:00.000Z', 4],
				[null, 1],
			])
			expect((await by('hour', 'Europe/Paris')).slice(0, 3)).toStrictEqual([
				['2026-10-24T22:00:00.000Z', 1],
				['2026-10-25T00:00:00.000Z', 1],
				['2026-10-25T01:00:00.000Z', 1],
			])
			expect(await by('week', 'Europe/Paris')).toStrictEqual([
				['2026-10-18T22:00:00.000Z', 4],
				['2026-10-25T23:00:00.000Z', 1],
				[null, 1],
			])
			expect(await by('month', 'Europe/Paris')).toStrictEqual([
				['2026-09-30T22:00:00.000Z', 5],
				[null, 1],
			])
			const createdAt = await Tick.groupBy(
				{
					by: ['createdAt'],
					truncate: { createdAt: 'year' },
					timeZone: 'Pacific/Kiritimati',
					_count: true,
				},
				M,
			)
			expect(createdAt).toHaveLength(1)
		})

		it('starts a day a clock change skips or repeats as PostgreSQL does', async () => {
			const rows = [
				// Santiago skips 2026-09-06 00:00, to 01:00.
				['America/Santiago', '2026-09-06T05:30:00Z', '2026-09-06T04:00:00Z'],
				['America/Santiago', '2026-09-06T03:30:00Z', '2026-09-05T04:00:00Z'],
				// Havana repeats 2025-11-02 00:00, from 01:00.
				['America/Havana', '2025-11-02T04:30:00Z', '2025-11-02T05:00:00Z'],
				['America/Havana', '2025-11-02T06:30:00Z', '2025-11-02T05:00:00Z'],
				// Lord Howe moves by half an hour; Kolkata is half an hour off.
				['Australia/Lord_Howe', '2026-04-04T15:10:00Z', '2026-04-04T13:00:00Z'],
				['Asia/Kolkata', '2026-01-01T10:10:00Z', '2025-12-31T18:30:00Z'],
				// Before 1970 an instant's milliseconds count below zero.
				['UTC', '1969-07-20T20:17:40.250Z', '1969-07-20T00:00:00Z'],
			] as const
			for (const [zone, at] of rows) {
				await Tick.create({ data: { zone, at: instant(at) } }, M)
			}
			for (const [zone, at, day] of rows) {
				const found = await Tick.groupBy(
					{
						by: ['at'],
						truncate: { at: 'day' },
						timeZone: zone,
						where: { zone, at: instant(at) },
					},
					M,
				)
				expect([zone, found[0]?.at?.toISOString()]).toStrictEqual([
					zone,
					instant(day).toISOString(),
				])
			}
			expect(await hours('Australia/Lord_Howe')).toStrictEqual([
				'2026-04-04T14:30:00.000Z',
			])
			expect(await hours('Asia/Kolkata')).toStrictEqual([
				'2026-01-01T09:30:00.000Z',
			])
			expect(await hours('America/Havana')).toStrictEqual([
				'2025-11-02T04:00:00.000Z',
				'2025-11-02T06:00:00.000Z',
			])
			expect(await hours('UTC')).toStrictEqual(['1969-07-20T20:00:00.000Z'])
		})
	})
}
