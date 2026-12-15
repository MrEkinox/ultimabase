// A date or an instant at the start of its unit (D-448), as PostgreSQL's
// `date_trunc` gives it: a day by the calendar alone, an instant by the
// calendar of a time zone. An hour keeps the offset of its instant; a longer
// unit starts at its local midnight, the instant after it when a clock change
// skips it, its second occurrence when one repeats it.
import type { GroupKey } from './adapter.ts'

type Truncate = NonNullable<GroupKey['truncate']>
type Unit = Truncate['unit']

const day = 86_400_000

/** The instant of a wall time read as UTC, any year included. */
function utc(year: number, month: number, date: number, hour = 0): number {
	const at = new Date(0)
	at.setUTCFullYear(year, month - 1, date)
	at.setUTCHours(hour)
	return at.getTime()
}

/** The first day of `unit` that holds the day `year-month-date`. */
function start(
	unit: Exclude<Unit, 'hour'>,
	year: number,
	month: number,
	date: number,
): readonly [number, number, number] {
	if (unit === 'year') return [year, 1, 1]
	if (unit === 'quarter') return [year, month - ((month - 1) % 3), 1]
	if (unit === 'month') return [year, month, 1]
	if (unit === 'day') return [year, month, date]
	// An ISO week starts on Monday.
	const monday = new Date(utc(year, month, date))
	monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7))
	return [
		monday.getUTCFullYear(),
		monday.getUTCMonth() + 1,
		monday.getUTCDate(),
	]
}

const pad = (value: number, width = 2) => String(value).padStart(width, '0')

/** A day, `'2026-12-14'`, at the start of its unit. */
function truncateDay(value: string, unit: Exclude<Unit, 'hour'>): string {
	const [year = 0, month = 1, date = 1] = value.split('-').map(Number)
	const [y, m, d] = start(unit, year, month, date)
	return `${pad(y, 4)}-${pad(m)}-${pad(d)}`
}

// By the zone in lower case, as `Intl` reads it: one format for each zone.
const formats = new Map<string, Intl.DateTimeFormat>()

/** The wall time of `instant` in `timeZone`: year, month, day, hour, minute, second. */
function wall(instant: number, timeZone: string): number[] {
	const key = timeZone.toLowerCase()
	let format = formats.get(key)
	if (format === undefined) {
		format = new Intl.DateTimeFormat('en-US', {
			timeZone,
			hourCycle: 'h23',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			second: 'numeric',
		})
		formats.set(key, format)
	}
	const parts = new Map(
		format.formatToParts(instant).map(({ type, value }) => [type, value]),
	)
	const types = ['year', 'month', 'day', 'hour', 'minute', 'second'] as const
	return types.map((type) => Number(parts.get(type)))
}

/** The offset of `timeZone` at `instant`, a whole second, in milliseconds. */
function offsetAt(instant: number, timeZone: string): number {
	const [year = 0, month = 1, date = 1, hour = 0, minute = 0, second = 0] =
		wall(instant, timeZone)
	return utc(year, month, date, hour) + (minute * 60 + second) * 1000 - instant
}

/**
 * The instant of wall time `local` (read as UTC) in `timeZone`, as
 * PostgreSQL resolves it: in a gap, by the offset before; when repeated, by
 * the offset after.
 */
function resolve(local: number, timeZone: string): number {
	const before = offsetAt(local - day, timeZone)
	const after = offsetAt(local + day, timeZone)
	if (before === after) return local - before
	const early = local - before
	const late = local - after
	const earlyBefore = offsetAt(early, timeZone) === before
	const lateBefore = offsetAt(late, timeZone) === before
	if (earlyBefore && lateBefore) return early
	if (!earlyBefore && !lateBefore) return late
	return early > late ? early : late
}

/** An instant at the start of its unit in `timeZone`. */
function truncateInstant(value: Date, unit: Unit, timeZone: string): Date {
	const instant = value.getTime()
	const [year = 0, month = 1, date = 1, , minute = 0, second = 0] = wall(
		instant,
		timeZone,
	)
	if (unit === 'hour') {
		const fraction = ((instant % 1000) + 1000) % 1000
		return new Date(instant - (minute * 60 + second) * 1000 - fraction)
	}
	const [y, m, d] = start(unit, year, month, date)
	return new Date(resolve(utc(y, m, d), timeZone))
}

/** A key's value at the start of its unit; `null` stays `null`. */
export function truncated(
	value: unknown,
	{ unit, timeZone }: Truncate,
): unknown {
	if (value instanceof Date)
		return truncateInstant(value, unit, timeZone ?? 'UTC')
	if (typeof value === 'string' && unit !== 'hour') {
		return truncateDay(value, unit)
	}
	return value
}
