// Each user model's kind (D-411): its name in lower camel case, or the
// `kind` defineUser writes. And what a plugin reads of a user caller: its
// model, id and row, and its subject.
import { Refused } from './errors.ts'
import type { Identity, Register, UserOf } from './rules.ts'
import { current } from './running.ts'
import type { ModelInfo } from './schema.ts'

const written = new WeakMap<object, string>()

/** Gives a user model's value the kind its `kind` writes (D-411). */
export function setUserKind(model: object, kind: string): void {
	written.set(model, kind)
}

const word = /^[a-z][A-Za-z0-9]*$/

/** The kind of the user model `name`, or startup stops (D-411). */
export function kindOf(value: object | undefined, name: string): string {
	const kind = value === undefined ? undefined : written.get(value)
	if (kind === undefined) return name.charAt(0).toLowerCase() + name.slice(1)
	if (!word.test(kind)) {
		throw new Refused(
			`${name}: its kind ${JSON.stringify(kind)} is not a word in lower camel case.`,
		)
	}
	return kind
}

/** The user models by kind, or startup stops on a kind taken (D-411). */
export function kindsOf(
	models: Iterable<ModelInfo>,
): ReadonlyMap<string, ModelInfo> {
	const kinds = new Map<string, ModelInfo>()
	for (const info of models) {
		const { kind } = info
		if (kind === undefined) continue
		if (kind === 'anonymous' || kind === 'master') {
			throw new Refused(
				`${info.name}: its kind is ${kind}, which names the ${kind} caller; write another kind.`,
			)
		}
		const other = kinds.get(kind)
		if (other !== undefined) {
			throw new Refused(
				`${other.name} and ${info.name} both have the kind ${kind}; write another kind on one.`,
			)
		}
		kinds.set(kind, info)
	}
	return kinds
}

/** A user caller's model, id and row (D-411). */
export type CallerUser = {
	/** Its user model's name. */
	readonly model: string
	readonly id: string
	readonly row: UserOf<Register>
}

/**
 * The caller's user model, id and row; `undefined` for anonymous, Master
 * and a kind the running application does not know (D-411).
 */
export function userOf(caller: Identity): CallerUser | undefined {
	if (!('user' in caller)) return undefined
	const info = current()?.resolved.kinds.get(caller.kind)
	if (info === undefined) return undefined
	return { model: info.name, id: caller.user.id, row: caller.user }
}

/**
 * The caller's subject, its model and id, as `StaffMember:<id>`, which a
 * plugin stores and compares (D-411); `undefined` as for `userOf`.
 */
export function subjectOf(caller: Identity): string | undefined {
	const user = userOf(caller)
	return user && `${user.model}:${user.id}`
}

/** What a rule's facts point at: the model it rules, and a default's field. */
class Ruling {
	readonly model: ModelInfo
	readonly field: string | undefined
	constructor(model: ModelInfo, field?: string) {
		this.model = model
		this.field = field
	}
}

/** The key of a rule's facts that holds its `Ruling` (D-411). */
const ruling: unique symbol = Symbol('ruling')
type Ruled = { readonly [ruling]: Ruling }
const ruled = new WeakMap<ModelInfo, Map<string | undefined, Ruled>>()

/** The key a rule's facts spread, made once per model and field. */
export function ruledBy(model: ModelInfo, field?: string): Ruled {
	let fields = ruled.get(model)
	if (fields === undefined)
		ruled.set(model, (fields = new Map<string | undefined, Ruled>()))
	let given = fields.get(field)
	if (given === undefined) {
		given = { [ruling]: new Ruling(model, field) }
		fields.set(field, given)
	}
	return given
}

/**
 * The caller's user id when it is a user of the model a rule's facts point
 * at: the model the rule rules, or the target of its `one` relation `field`,
 * a default's own field when none is given (D-411). `undefined` for any other
 * caller, a user of another model with an equal id too, and for facts the
 * kernel did not give.
 */
export function viewerOf(
	facts: { readonly caller: Identity },
	field?: string,
): string | undefined {
	const at: unknown = Reflect.get(facts, ruling)
	if (!(at instanceof Ruling)) return undefined
	const name = field ?? at.field
	const relation = name === undefined ? undefined : at.model.fields.get(name)
	const target =
		name === undefined
			? at.model.name
			: relation?.kind === 'one'
				? relation.target
				: undefined
	const user = userOf(facts.caller)
	return user !== undefined && user.model === target ? user.id : undefined
}
