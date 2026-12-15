// `truncate` and `timeZone` (D-448), `_first`, `_last` and `orderWithin`
// (D-449): what the kernel refuses, what a read rule hides, and the types.
import { asUser } from '@ultimabase/testing'
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	expectTypeOf,
	it,
	vi,
} from 'vitest'
import type { Identity } from './index.ts'
import { defineApp, defineModel, master, memory } from './index.ts'

const M = { as: master }
const user = { as: asUser({ id: 'ada' }) }

const Day = defineModel({
	name: 'Day',
	fields: (f) => ({
		day: f.date(),
		at: f.dateTime({ optional: true }),
		users: f.number({ integer: true, optional: true }),
		label: f.string({ optional: true }),
		tags: f.string({ list: true }),
		secret: f.number({ optional: true }).with({
			access: { read: ({ caller }) => caller.kind === 'master' },
		}),
	}),
}).with({ access: { read: () => true } })

const refused = async (args: unknown, as: { as: Identity } = M) =>
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the kernel's checks are what is tested.
	Day.groupBy(args as Parameters<typeof Day.groupBy>[0], as).then(
		() => 'accepted',
		(error: unknown) => (error instanceof Error ? error.message : 'thrown'),
	)

describe('groupBy truncate and _first', () => {
	let app: ReturnType<typeof defineApp>
	beforeEach(async () => {
		app = defineApp({ database: memory(), models: [Day] })
		await app.start()
		await Day.createMany(
			{
				data: [
					{ day: '2026-01-05', users: 1, secret: 9 },
					{ day: '2026-01-07', users: 2, secret: 8 },
				],
			},
			M,
		)
	})
	afterEach(async () => app.stop())

	it('refuses a field, a unit or a time zone truncate does not take', async () => {
		const cases: [unknown, string][] = [
			[
				{ by: ['label'], truncate: { day: 'week' } },
				'truncate.day must be a field of by.',
			],
			[
				{ by: ['label'], truncate: { label: 'week' } },
				'truncate.label is a string field; truncate takes date and dateTime fields.',
			],
			[
				{ by: ['day'], truncate: { day: 'hour' } },
				'truncate.day must be one of day, week, month, quarter, year.',
			],
			[
				{ by: ['at'], truncate: { at: 'minute' }, timeZone: 'UTC' },
				'truncate.at must be one of hour, day, week, month, quarter, year.',
			],
			[
				{ by: ['at'], truncate: { at: 'day' } },
				"timeZone is required: truncate.at groups instants by a calendar's days.",
			],
			[
				{ by: ['day'], truncate: { day: 'week' }, timeZone: 'UTC' },
				'timeZone takes the zone of an instant truncate names, and there is none.',
			],
			[
				{ by: ['day'], timeZone: 'UTC' },
				'timeZone takes the zone of an instant truncate names, and there is none.',
			],
		]
		for (const [args, message] of cases) {
			expect(await refused(args)).toBe(message)
		}
		for (const timeZone of ['Nope/Zone', '+01:00', 3]) {
			expect(
				await refused({ by: ['at'], truncate: { at: 'day' }, timeZone }),
			).toBe('timeZone must be an IANA time zone, such as Europe/Paris.')
		}
		const zoned = await Day.groupBy(
			{ by: ['at'], truncate: { at: 'day' }, timeZone: 'europe/paris' },
			M,
		)
		expect(zoned).toStrictEqual([{ at: null }])
	})

	it('reads a time zone the same in any case, once', async () => {
		await Day.create({ data: { day: '2026-01-08', at: new Date(0) } }, M)
		const formats = vi.spyOn(Intl, 'DateTimeFormat')
		const made = async (timeZone: string) => {
			formats.mockClear()
			await Day.groupBy({ by: ['at'], truncate: { at: 'day' }, timeZone }, M)
			return formats.mock.calls.length
		}
		await made('Europe/Berlin')
		expect(await made('europe/BERLIN')).toBe(await made('Europe/Berlin'))
		formats.mockRestore()
	})

	it('requires orderWithin with _first or _last, and refuses it alone', async () => {
		const required =
			'orderWithin is required: _first and _last read the rows in its order.'
		expect(await refused({ by: ['day'], _first: { users: true } })).toBe(
			required,
		)
		expect(
			await refused({ by: ['day'], orderBy: { _last: { users: 'asc' } } }),
		).toBe(required)
		expect(
			await refused({ by: ['day'], having: { users: { _first: 1 } } }),
		).toBe(required)
		expect(
			await refused({ by: ['day'], _count: true, orderWithin: { day: 'asc' } }),
		).toBe(
			'orderWithin orders the rows for _first and _last, which the query does not use.',
		)
		const first = { by: ['label'], _first: { users: true } }
		expect(await refused({ ...first, orderWithin: {} })).toBe(
			'orderWithin takes one field.',
		)
		expect(
			await refused({ ...first, orderWithin: { day: 'asc', users: 'asc' } }),
		).toBe('orderWithin takes one field.')
		expect(await refused({ ...first, orderWithin: { tags: 'asc' } })).toBe(
			'orderWithin.tags is a list, which cannot be sorted.',
		)
		expect(
			await refused({ ...first, orderWithin: { day: { sort: 'asc' } } }),
		).toBe("orderWithin.day is required: it sorts by 'asc' or 'desc'.")
		await expect(
			// @ts-expect-error: the types require orderWithin too.
			Day.aggregate({ _last: { users: true } }, M),
		).rejects.toThrow(required)
		await expect(
			Day.aggregate({ _count: true, orderWithin: { day: 'asc' } }, M),
		).rejects.toThrow('which the query does not use')
	})

	it('hides a field with a read rule from _first, _last and orderWithin', async () => {
		expect(
			await refused(
				{
					by: ['label'],
					_first: { secret: true },
					orderWithin: { day: 'asc' },
				},
				user,
			),
		).toBe(
			'_first.secret: Day.secret has a read rule; only Master aggregates on it.',
		)
		expect(
			await refused(
				{
					by: ['label'],
					_last: { users: true },
					orderWithin: { secret: 'asc' },
				},
				user,
			),
		).toBe(
			'orderWithin.secret: Day.secret has a read rule; only Master sorts on it.',
		)
		const groups = await Day.groupBy(
			{
				by: ['label'],
				_first: { secret: true },
				_last: { secret: true },
				orderWithin: { secret: 'asc' },
			},
			M,
		)
		expect(groups).toStrictEqual([
			{ label: null, _first: { secret: 8 }, _last: { secret: 9 } },
		])
	})

	it('types truncate, timeZone, _first, _last and orderWithin', async () => {
		const groups = await Day.groupBy(
			{ by: ['day'], truncate: { day: 'week' }, _count: true },
			M,
		)
		expectTypeOf(groups[0]?.day).toEqualTypeOf<string | undefined>()
		const { _last } = await Day.aggregate(
			{ _last: { at: true, users: true }, orderWithin: { day: 'asc' } },
			M,
		)
		expectTypeOf(_last).toEqualTypeOf<{
			readonly at: Date | null
			readonly users: number | null
		}>()
		void Day.groupBy(
			// @ts-expect-error: a day has no hour.
			{ by: ['day'], truncate: { day: 'hour' } },
			M,
		).catch(() => undefined)
		void Day.groupBy(
			// @ts-expect-error: an instant needs a time zone.
			{ by: ['at'], truncate: { at: 'day' } },
			M,
		).catch(() => undefined)
		void Day.groupBy(
			// @ts-expect-error: `label` is not grouped.
			{ by: ['day'], truncate: { label: 'day' } },
			M,
		).catch(() => undefined)
		void Day.groupBy(
			// @ts-expect-error: `_first` needs `orderWithin`.
			{ by: ['day'], _first: { users: true } },
			M,
		).catch(() => undefined)
		void Day.aggregate(
			// @ts-expect-error: `_last` needs `orderWithin`.
			{ _last: { users: true } },
			M,
		).catch(() => undefined)
		const all = await Day.groupBy(
			{
				by: ['at'],
				truncate: { at: 'hour' },
				timeZone: 'Europe/Paris',
				having: { users: { _last: { gt: 1 } } },
				orderBy: { _first: { users: 'desc' } },
				_last: { users: true },
				orderWithin: { users: { sort: 'asc', nulls: 'first' } },
			},
			M,
		)
		expect(all).toStrictEqual([{ at: null, _last: { users: 2 } }])
	})
})
