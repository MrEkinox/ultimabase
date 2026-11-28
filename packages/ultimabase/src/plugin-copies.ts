// A plugin's models for each user model (D-411): a plugin's model relating to
// `AppUser` (D-333) is a template the kernel copies for each user model whose
// `use` lists the plugin, `UserAuthSession` for `User`, stored beside the user
// model's table. A plugin runs a copy's queries through `copyOf`.
import { AppUser } from './app-user.ts'
import { queriesOf } from './define-model.ts'
import type { FieldDefinition, ModelDefinition } from './definition.ts'
import { modelDefinitions } from './definition.ts'
import { Refused } from './errors.ts'
import { snake } from './snake.ts'

/** Whether a field relates to the application's user model. */
function toUser(field: FieldDefinition): boolean {
	if (field.kind === 'oneOf') {
		return [...field.targets.values()].some((target) => target() === AppUser)
	}
	return field.kind !== 'scalar' && field.kind !== 'virtual'
		? field.target() === AppUser
		: false
}

/** Whether a plugin's model is a template, relating to `AppUser`. */
const isTemplate = (definition: ModelDefinition): boolean =>
	[...definition.fields.values()].some(toUser)

/** The table of a copy: the user model's, then the template's (D-63). */
function dbNameOf(
	user: ModelDefinition,
	template: ModelDefinition,
): string | undefined {
	if (user.dbName === undefined && template.dbName === undefined) {
		return undefined
	}
	const table = template.dbName ?? snake(template.name)
	return `${user.dbName ?? snake(user.name)}_${table}`
}

/** The models as startup reads them, by name (D-110). */
type Models = {
	readonly definitions: Map<string, ModelDefinition>
	readonly names: Map<object, string>
	readonly owners: Map<string, string | undefined>
}

/**
 * Replaces each plugin's template with its copies, one per user model whose
 * `use` lists the plugin, or stops startup when none does. Returns the user
 * model of each copy.
 */
export function withCopies({
	definitions,
	names,
	owners,
}: Models): ReadonlyMap<string, string> {
	const users = [...definitions.values()].filter((definition) =>
		definition.uses.some((use) => use.code.userModel),
	)
	const served = new Map<string, string>()
	for (const [value, name] of [...names]) {
		const plugin = owners.get(name)
		const template = definitions.get(name)
		if (plugin === undefined || template === undefined) continue
		if (!isTemplate(template)) continue
		definitions.delete(name)
		names.delete(value)
		owners.delete(name)
		const listing = users.filter((user) =>
			user.uses.some((use) => use.code.name === plugin),
		)
		if (listing.length === 0) {
			throw new Refused(
				`${name}: the ${plugin} plugin needs a user model whose use lists it, and none does.`,
			)
		}
		for (const user of listing) {
			const copy = `${user.name}${name}`
			if (owners.has(copy)) {
				throw new Refused(
					`${copy}: ${plugin} copies ${name} for ${user.name} under this name, which another model has.`,
				)
			}
			definitions.set(copy, {
				...template,
				name: copy,
				dbName: dbNameOf(user, template),
				queries: queriesOf(copy),
			})
			names.set(copyOf(value, user.name), copy)
			owners.set(copy, plugin)
			served.set(copy, user.name)
		}
	}
	return served
}

const handles = new WeakMap<object, Map<string, object>>()

/**
 * `template`'s copy for the user model named `user` (D-411), whose queries
 * a plugin runs: `copyOf(AuthSession, 'StaffMember').findMany(...)`.
 */
export function copyOf<T extends object>(template: T, user: string): T {
	const definition = modelDefinitions.get(template)
	if (definition === undefined) {
		throw new Refused('copyOf takes a model defineModel returned.')
	}
	let copies = handles.get(template)
	if (copies === undefined)
		handles.set(template, (copies = new Map<string, object>()))
	let copy = copies.get(user)
	if (copy === undefined) {
		const name = `${user}${definition.name}`
		copy = Object.freeze({ ...template, name, ...queriesOf(name) })
		copies.set(user, copy)
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the template's members, its queries run on the copy
	return copy as T
}
