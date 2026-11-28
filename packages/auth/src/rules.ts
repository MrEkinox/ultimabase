// auth's ready-made rules and default (D-10, D-62, D-79, D-83, D-241), and their
// function counterpart (D-181): each reads the caller, the record's stored
// keys (D-77) and the value written.
import type { Caller, CallerRule, Identity, UserIdentity } from 'ultimabase'
import { isMaster, PublicError, userOf, viewerOf } from 'ultimabase'

/** A user model's kind, as the application registers it (D-411). */
export type Kind = UserIdentity['kind']
/** The kinds a rule lets in: one, or a list of them (D-411). */
export type Kinds<K extends string> = K | readonly K[]
/** The row of a caller of the kind `K`, or of any kind `K` lists. */
export type UserOfKind<K extends string> = UserIdentity extends infer U
	? U extends { readonly kind: infer C; readonly user: infer R }
		? K extends C
			? R
			: never
		: never
	: never

const listOf = (kinds: Kinds<string>): readonly string[] =>
	typeof kinds === 'string' ? [kinds] : kinds

/** The caller's user when it is of a kind `kinds` lists. */
function userIn(caller: Caller, kinds: readonly string[]): object | undefined {
	return 'user' in caller && kinds.includes(caller.kind)
		? caller.user
		: undefined
}

/**
 * The rule "the caller is signed in as one of `kinds`" (D-10, D-411):
 * `isAuthenticated('user')`, `isAuthenticated(['user', 'staff'])`.
 */
export function isAuthenticated<const K extends Kind>(
	kinds: Kinds<K>,
): CallerRule {
	const listed = listOf(kinds)
	return ({ caller }) => userIn(caller, listed) !== undefined
}

/**
 * A rule for callers of `kinds` only, which receives `user`, that kind's
 * row (D-79, D-411); it is `false` for anyone else. Its facts come from
 * where it is used, as `anyOf`'s do; a read rule may still return a filter.
 */
export function signedIn<
	const K extends Kind,
	Facts extends { readonly caller: Caller },
	R extends boolean | object,
>(
	kinds: Kinds<K>,
	rule: (facts: Facts & { readonly user: UserOfKind<K> }) => R,
): (facts: Facts) => R | false {
	const listed = listOf(kinds)
	return (facts) => {
		const user = userIn(facts.caller, listed)
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the row of a caller whose kind `kinds` lists.
		return user === undefined
			? false
			: rule({ ...facts, user: user as UserOfKind<K> })
	}
}

/**
 * A function's `run` for callers of `kinds` only, which receives `user`
 * (D-181, D-411); anyone else, Master too, is refused with
 * `UNAUTHENTICATED`. The access rule refuses them first: this is the
 * fallback for a function opened wider.
 */
export function signedInRun<
	const K extends Kind,
	Facts extends { readonly caller: Caller },
	R,
>(
	kinds: Kinds<K>,
	run: (facts: Facts & { readonly user: UserOfKind<K> }) => R,
): (facts: Facts) => R {
	const listed = listOf(kinds)
	return (facts) => {
		const user = userIn(facts.caller, listed)
		if (user === undefined) {
			throw new PublicError(
				'UNAUTHENTICATED',
				`This function needs a signed-in ${listed.join(' or ')}.`,
			)
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the row of a caller whose kind `kinds` lists.
		return run({ ...facts, user: user as UserOfKind<K> })
	}
}

type Ref = { readonly id: string } | null
type Connected = { readonly connect: { readonly id: string } }
type Keys<V, Shape> = {
	[P in keyof V]-?: NonNullable<V[P]> extends Shape ? P : never
}[keyof V]
/** The relations a write may connect, which may also create (D-128). */
type Connects<V> = {
	[P in keyof V]-?: [Extract<NonNullable<V[P]>, Connected>] extends [never]
		? never
		: P
}[keyof V]
/** The `one` relations a read rule's `where` filters with `is` (D-241). */
type Filtered<W> = {
	[P in keyof W]-?: 'is' extends keyof NonNullable<W[P]> ? P : never
}[keyof W]
/**
 * The record's `one` relations, those a create connects or a read filters, or
 * any name outside a model's rules.
 */
type OwnerKey<Facts> = [Facts] extends [never]
	? string
	: Facts extends { readonly record: infer R }
		? Keys<R, Ref>
		: Facts extends { readonly where: (filter: infer W) => unknown }
			? Facts extends { readonly value: infer V }
				? Connects<V>
				: Filtered<W>
			: Facts extends { readonly operation: 'read' }
				? 'a read rule without where has no record to own'
				: Facts extends { readonly value: infer V }
					? Connects<V>
					: string

/** The facts it needs; a read rule's are refused on the name alone. */
type Owned<Facts, K extends string> = Facts extends {
	readonly operation: 'read'
}
	? Facts
	: Facts extends { readonly record: unknown }
		? Facts & { readonly record: { readonly [P in K]: Ref } }
		: Facts extends { readonly value: unknown }
			? Facts
			: Facts & { readonly record: { readonly [P in K]: Ref } }

/** A model read rule's filter, a boolean anywhere else. */
type Owns<Facts> = Facts extends {
	readonly operation: 'read'
	readonly where: (filter: never) => infer F
}
	? F | false
	: boolean

const get = (value: unknown, key: string): unknown =>
	typeof value === 'object' && value !== null
		? Reflect.get(value, key)
		: undefined

/**
 * The rule "the caller is the user this `one` relation points to, before and
 * after the write" (D-79): the stored key (D-77) when there is one, and the
 * value written, which may only connect the caller. A create that does not
 * write the relation leaves it to its default. A model read rule gets the
 * filter on the relation (D-241); other facts with neither a record nor a
 * value, as a function's, own nothing. Its facts come from where it is used,
 * so a wrong name fails on the name.
 */
export function isOwner<
	Facts extends { readonly caller: Caller },
	const K extends OwnerKey<Facts>,
>(field: K): (facts: Owned<Facts, K>) => Owns<Facts>
export function isOwner(
	field: string,
): (facts: { readonly caller: Caller }) => unknown {
	return (facts) => {
		// The caller as a user of the relation's target only (D-411).
		const id = viewerOf(facts, field)
		if (id === undefined) return false
		const record = get(facts, 'record')
		const value = get(facts, 'value')
		if (record === undefined && value === undefined) {
			const where = get(facts, 'where')
			// A read: the rows whose relation is the caller. Else nothing it owns.
			if (get(facts, 'operation') !== 'read' || typeof where !== 'function')
				return false
			const filter: unknown = Reflect.apply(where, undefined, [
				{ [field]: { is: { id } } },
			])
			return filter
		}
		if (record !== undefined && get(get(record, field), 'id') !== id)
			return false
		const written = get(value, field)
		return written === undefined || get(get(written, 'connect'), 'id') === id
	}
}

/** The rule "the caller is this record", a user of its model (D-62, D-411). */
export function isSelf(facts: {
	readonly caller: Caller
	readonly record: { readonly id: string }
}): boolean {
	const id = viewerOf(facts)
	return id !== undefined && id === facts.record.id
}

/**
 * The default "whoever creates the record" (D-53, D-62): the caller's
 * `{ id }` when it is a user of the relation's target (D-411), no value
 * otherwise. Its declared return type spares the user model's own defaults
 * the annotation.
 */
export function currentUser(facts: {
	readonly caller: Caller
}): { readonly id: string } | undefined {
	const id = viewerOf(facts)
	return id === undefined ? undefined : { id }
}

/**
 * Refuses a command on the user `id` of `model` unless `caller` is Master or
 * that user, a caller of that model (D-411): the check of the user commands
 * auth and its sign-in methods add, which these reach as
 * `AuthApi.selfOrMaster` (D-346).
 */
export function selfOrMaster(
	caller: Identity | undefined,
	model: string,
	id: string,
	command: string,
): void {
	const user = caller === undefined ? undefined : userOf(caller)
	const self = user?.model === model && user.id === id
	if (!self && (caller === undefined || !isMaster(caller))) {
		throw new PublicError(
			'ACCESS_DENIED',
			`${model}.${command} runs as Master or as the user.`,
		)
	}
}
