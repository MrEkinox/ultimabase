// A plugin's functions for each user model (D-411): declared once, built for
// each user model whose `use` lists the plugin, the model's kind in front of
// each function's name and each type's: `staffSignIn`, `StaffSignedIn`.
import type { ExposedModel } from './exposed.ts'
import { functionDefinitions } from './definition.ts'
import { Refused } from './errors.ts'
import { isObject } from './query-where.ts'
import type { UserIdentity } from './rules.ts'

/** One user model, as a plugin's `userFunctions` names its functions for it. */
export interface UserFunctions {
	readonly model: ExposedModel
	/** The model's kind, one the application registers (D-411). */
	readonly kind: UserIdentity['kind']
	/** A function's name for this model: `signIn` is `staffSignIn`. */
	readonly name: (base: string) => string
	/** A type's name for this model: `SignedIn` is `StaffSignedIn`. */
	readonly type: (base: string) => string
}

const capitalized = (word: string): string =>
	`${word.charAt(0).toUpperCase()}${word.slice(1)}`

/** The functions `declare` builds for each user model listing `plugin`. */
export function userFunctionsOf(
	plugin: string,
	declare: Function,
	models: readonly ExposedModel[],
	context: object,
): readonly unknown[] {
	const all: unknown[] = []
	for (const model of models) {
		const { kind } = model
		if (kind === undefined || !model.used) continue
		const user: UserFunctions = Object.freeze({
			model,
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the kind of a user model the application registers (D-411).
			kind: kind as UserIdentity['kind'],
			name: (base: string) => `${kind}${capitalized(base)}`,
			type: (base: string) => `${capitalized(kind)}${base}`,
		})
		const values: unknown = Reflect.apply(declare, undefined, [user, context])
		if (!Array.isArray(values)) {
			throw new TypeError(`${plugin}.userFunctions returns an array.`)
		}
		for (const value of values) {
			const name = isObject(value)
				? functionDefinitions.get(value)?.name
				: undefined
			const named = name?.startsWith(kind) === true
			if (
				name !== undefined &&
				!(named && /^[A-Z]/.test(name.slice(kind.length)))
			) {
				throw new Refused(
					`${plugin}.userFunctions names ${name} for the kind ${kind}: name it with user.name, ${user.name(name)}.`,
				)
			}
			all.push(value)
		}
	}
	return all
}
