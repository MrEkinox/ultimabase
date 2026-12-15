// `groupBy` (D-146): the rows the caller reads in groups of the same `by`
// values, each with the aggregates of `aggregate` (D-143), kept by its
// `having` (D-149), sorted by its keys or its aggregates, then paged. A date
// or an instant is grouped by the start of its day, week, month, quarter,
// year or hour (D-448).
import type { AggregateRead, GroupKey } from './adapter.ts'
import type { Asked, Key } from './aggregate.ts'
import {
	checked,
	keys,
	shaped,
	toAggregate,
	typeOf,
	wanted,
	within,
} from './aggregate.ts'
import { InvalidQuery } from './errors.ts'
import type { Position } from './group-having.ts'
import { having } from './group-having.ts'
import type { Context } from './query-context.ts'
import { filtered, given } from './query-context.ts'
import { integer } from './query-args.ts'
import { direction, sortOf } from './query-order.ts'
import { entries, isObject } from './query-where.ts'
import type { Store } from './transaction.ts'

type Sort = NonNullable<AggregateRead['orderBy']>[number]
type Truncate = NonNullable<GroupKey['truncate']>

const units = ['hour', 'day', 'week', 'month', 'quarter', 'year'] as const

/**
 * An IANA time zone name `Intl` knows, as written (D-448): `Intl` spells some
 * by names older than the database's, `Asia/Calcutta` for `Asia/Kolkata`.
 */
function zoneOf(value: unknown): string {
	const message = 'timeZone must be an IANA time zone, such as Europe/Paris.'
	// An offset such as `+01:00` is no name, and PostgreSQL reads its sign
	// the other way.
	if (typeof value !== 'string' || !/^[A-Za-z]/.test(value)) {
		throw new InvalidQuery('timeZone', message)
	}
	try {
		Intl.DateTimeFormat('en-US', { timeZone: value })
	} catch {
		throw new InvalidQuery('timeZone', message)
	}
	return value
}

/**
 * The unit of each field `truncate` names, a field of `by` that is a date
 * or an instant; an instant's in `timeZone`, which only it takes (D-448).
 */
function truncation(
	{ model }: Context,
	found: ReadonlyMap<string, unknown>,
	by: readonly string[],
): Map<string, Truncate> {
	const result = new Map<string, Truncate>()
	const named = found.has('truncate') ? found.get('truncate') : {}
	const instants: [string, Truncate['unit']][] = []
	for (const [field, value] of entries(named, 'truncate')) {
		const path = `truncate.${field}`
		if (!by.includes(field)) {
			throw new InvalidQuery(path, `${path} must be a field of by.`)
		}
		const type = typeOf(model, field, path)
		if (type !== 'date' && type !== 'dateTime') {
			throw new InvalidQuery(
				path,
				`${path} is a ${type} field; truncate takes date and dateTime fields.`,
			)
		}
		const unit = units.find((each) => each === value)
		if (unit === undefined || (unit === 'hour' && type === 'date')) {
			const taken = units.slice(type === 'date' ? 1 : 0).join(', ')
			throw new InvalidQuery(path, `${path} must be one of ${taken}.`)
		}
		if (type === 'dateTime') instants.push([field, unit])
		else result.set(field, { unit })
	}
	if (!found.has('timeZone')) {
		const [first] = instants[0] ?? []
		if (first === undefined) return result
		throw new InvalidQuery(
			'timeZone',
			`timeZone is required: truncate.${first} groups instants by a calendar's days.`,
		)
	}
	if (instants.length === 0) {
		throw new InvalidQuery(
			'timeZone',
			'timeZone takes the zone of an instant truncate names, and there is none.',
		)
	}
	const timeZone = zoneOf(found.get('timeZone'))
	for (const [field, unit] of instants) result.set(field, { unit, timeZone })
	return result
}

/**
 * The fields of `by`, or of `distinct` (D-147), each checked; a `one`
 * relation the row stores.
 */
function grouping(
	{ model, scope }: Context,
	value: unknown,
	name: 'by' | 'distinct',
): string[] {
	const message = `${name} must be a non-empty list of fields.`
	const list: readonly unknown[] = Array.isArray(value) ? value : []
	if (list.length === 0) throw new InvalidQuery(name, message)
	const [verb, done] =
		name === 'by'
			? (['aggregates', 'grouped'] as const)
			: (['compares', 'compared'] as const)
	const fields: string[] = []
	for (const [index, field] of list.entries()) {
		const path = `${name}.${index}`
		if (typeof field !== 'string') throw new InvalidQuery(path, message)
		if (fields.includes(field)) {
			throw new InvalidQuery(path, `${path} repeats ${field}.`)
		}
		const known = model.fields.get(field)
		if (known?.kind !== 'one' || !known.stored || known.of !== undefined) {
			typeOf(model, field, path, done)
		}
		scope.check(model, field, path, verb)
		fields.push(field)
	}
	return fields
}

/** Groups by a relation's target id, `null` when the caller cannot read it. */
async function keyOf(context: Context, field: string): Promise<GroupKey> {
	const known = context.model.fields.get(field)
	if (known?.kind !== 'one') return { field }
	const where = await context.scope.filter(known.target, false)
	if (where === undefined) return { field }
	return { field: 'id', through: [{ relation: field, where }] }
}

/**
 * The keys of a `findMany`'s `distinct`, which a cursor cannot page (D-147):
 * `undefined` without one.
 */
export async function distinctOf(
	context: Context,
	args: unknown,
): Promise<GroupKey[] | undefined> {
	if (!isObject(args) || args['distinct'] === undefined) return undefined
	if (args['cursor'] !== undefined) {
		throw new InvalidQuery('distinct', 'distinct cannot be used with cursor.')
	}
	const fields = grouping(context, args['distinct'], 'distinct')
	return Promise.all(fields.map(async (field) => keyOf(context, field)))
}

/**
 * An aggregate's position in a group's values, after its keys; one the
 * result does not ask for is added to `aggregates`.
 */
const positions =
	(by: readonly string[], aggregates: Asked[]): Position =>
	(asked) => {
		const index = aggregates.findIndex(
			(each) => each.key === asked.key && each.field === asked.field,
		)
		if (index !== -1) return by.length + index
		aggregates.push(asked)
		return by.length + aggregates.length - 1
	}

/** The groups' sort: each key of `orderBy`, then the other fields of `by`. */
function sorts(
	context: Context,
	value: unknown,
	by: readonly string[],
	at: Position,
): Sort[] {
	const parts: readonly unknown[] = Array.isArray(value) ? value : [value]
	const sorted: Sort[] = []
	for (const [index, part] of parts.entries()) {
		const base = Array.isArray(value) ? `orderBy.${index}` : 'orderBy'
		for (const [name, order] of entries(part, base)) {
			const path = `${base}.${name}`
			if (by.includes(name)) {
				const known = context.model.fields.get(name)
				const optional = known?.kind !== 'many' && known?.optional === true
				sorted.push({ at: by.indexOf(name), ...sortOf(order, path, optional) })
				continue
			}
			const key = keys.find((each): each is Key => each === name)
			if (key === undefined) {
				throw new InvalidQuery(
					path,
					`${path} must be a field of by or an aggregate.`,
				)
			}
			if (key === '_count' && !isObject(order)) {
				const asked = { key, field: undefined }
				sorted.push({ at: at(asked), direction: direction(order, path) })
				continue
			}
			for (const [field, each] of entries(order, path)) {
				const asked = checked(context, key, field, `${path}.${field}`)
				const sort = direction(each, `${path}.${field}`)
				sorted.push({ at: at(asked), direction: sort })
			}
		}
	}
	for (const [index] of by.entries()) {
		if (!sorted.some((sort) => sort.at === index)) {
			sorted.push({ at: index, direction: 'asc' })
		}
	}
	return sorted
}

export async function groupBy(
	context: Context,
	store: Store,
	args: unknown,
): Promise<unknown> {
	const { model } = context
	const allowed = [
		'by',
		'truncate',
		'timeZone',
		'where',
		'having',
		'orderBy',
		'orderWithin',
		'skip',
		'take',
		...keys,
	]
	const found = given(args, model.name, allowed, ['by'])
	const by = grouping(context, found.get('by'), 'by')
	const truncated = truncation(context, found, by)
	const asked = wanted(context, found)
	const aggregates = [...asked]
	const position = positions(by, aggregates)
	const orderBy = sorts(context, found.get('orderBy') ?? {}, by, position)
	const filter = found.has('having')
		? having(context, found.get('having'), by, position)
		: undefined
	const order = within(context, found, aggregates)
	const page: { skip?: number; take?: number } = {}
	if (found.has('skip')) page.skip = integer(found.get('skip'), 'skip', 0)
	if (found.has('take')) page.take = integer(found.get('take'), 'take', 0)
	const where = await filtered(context, found, 'read')
	const groupKeys = await Promise.all(
		by.map(async (field): Promise<GroupKey> => {
			const truncate = truncated.get(field)
			return truncate ? { field, truncate } : keyOf(context, field)
		}),
	)
	const groups = await store.aggregate({
		model: model.name,
		...(where && { where }),
		aggregates: aggregates.map(toAggregate),
		by: groupKeys,
		...(filter && { having: filter }),
		orderBy,
		...(order && { within: order }),
		...page,
	})
	return groups.map((values) => {
		const row: { [field: string]: unknown } = {}
		for (const [index, field] of by.entries()) {
			const value = values[index] ?? null
			const relation = model.fields.get(field)?.kind === 'one'
			row[field] = relation && value !== null ? { id: value } : value
		}
		return { ...row, ...shaped(found, asked, values.slice(by.length)) }
	})
}
