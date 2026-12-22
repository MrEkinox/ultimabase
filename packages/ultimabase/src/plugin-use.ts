// A model's plugins at `defineModel` (D-89): the entries of its `use`, the
// fields they add and the commands they build, which run in their command.
import type {
	FieldDefinition,
	IndexDefinition,
	ModelDefinition,
	PluginCode,
	PluginRecord,
	PluginUse,
} from './definition.ts'
import { fieldBuilders, fieldDefinitions, pluginEntries } from './definition.ts'
import type { Command } from './plugin-code.ts'
import { hooksFor, inCommand } from './plugin-code.ts'
import { isObject, systemFields } from './query-where.ts'
import { deprecatable } from './described.ts'
import { Refused } from './errors.ts'
import { knownOptions } from './known-options.ts'

/** The kernel's names, which a model's field cannot take (D-22, D-20, D-134, D-148). */
const reserved = new Set([
	...systemFields,
	'AND',
	'OR',
	'NOT',
	'_count',
	'_search',
	'_relevance',
])

/**
 * Adds the fields a `fields` callback, or a plugin's `addedFields`, built.
 * `owners` names the plugin that added each field.
 */
export function addFields(
	model: string,
	built: unknown,
	fields: Map<string, FieldDefinition>,
	owners: Map<string, string>,
	plugin?: string,
): void {
	if (!isObject(built)) {
		const part = plugin === undefined ? 'fields' : `${plugin}.addedFields`
		throw new Refused(`${model}: ${part} must return an object of fields.`)
	}
	for (const [field, value] of Object.entries(built)) {
		const recorded =
			typeof value === 'object' && value !== null
				? fieldDefinitions.get(value)
				: undefined
		if (recorded === undefined) {
			throw new Refused(`${model}.${field} is not a field a builder returned.`)
		}
		if (reserved.has(field)) {
			throw new Refused(`${model}.${field}: the kernel owns this name.`)
		}
		if (plugin !== undefined && fields.has(field)) {
			const owner = owners.get(field) ?? model
			throw new Refused(
				`${model}.${field}: ${plugin} adds a field ${owner} already has.`,
			)
		}
		knownOptions(`${model}.${field}`, recorded)
		deprecatable(`${model}.${field}`, recorded)
		fields.set(field, recorded)
		if (plugin !== undefined) owners.set(field, plugin)
	}
}

/** The names a model's value holds besides its queries, which no command takes. */
export const modelMethods: readonly string[] = [
	'name',
	'with',
	'nullable',
	'paginated',
	'paginate',
	'commands',
]

/** A plugin's command on a model, with the plugin that adds it. */
export type PluginCommand = { readonly plugin: string; readonly value: unknown }

/** Runs a command's function, or each function of its object, as it. */
function wrapped(value: unknown, command: Command, path: string): unknown {
	const run =
		(fn: Function) =>
		(...args: unknown[]): unknown =>
			inCommand(command, () => {
				const result: unknown = Reflect.apply(fn, undefined, args)
				return result
			})
	if (typeof value === 'function') return run(value)
	const refused = new TypeError(
		`${path} is a function or an object of functions.`,
	)
	if (!isObject(value)) throw refused
	const functions: { [key: string]: unknown } = {}
	for (const [key, fn] of Object.entries(value)) {
		if (typeof fn !== 'function') throw refused
		functions[key] = run(fn)
	}
	return Object.freeze(functions)
}

function commandsOf(
	model: string,
	uses: readonly PluginUse[],
	methods: ReadonlySet<string>,
): ReadonlyMap<string, PluginCommand> {
	const commands = new Map<string, PluginCommand>()
	for (const { code, model: given } of uses) {
		if (code.commands === undefined) continue
		const built: unknown = Reflect.apply(code.commands, undefined, [given])
		if (!isObject(built)) {
			throw new TypeError(`${code.name}.commands returns an object.`)
		}
		for (const [command, value] of Object.entries(built)) {
			const path = `${model}.${command}`
			if (methods.has(command)) {
				throw new Refused(
					`${path}: ${code.name} adds a command named after a model method.`,
				)
			}
			const other = commands.get(command)
			if (other !== undefined) {
				throw new Refused(
					`${path}: ${other.plugin} and ${code.name} both add this command.`,
				)
			}
			const running = { model, plugin: code.name, command }
			const plugin = code.name
			commands.set(command, { plugin, value: wrapped(value, running, path) })
		}
	}
	return commands
}

/**
 * Reads a model's `use`: each entry once, the fields its plugins add into
 * `fields`, and their commands, built with `queries`.
 */
/** The plugin entries `use` lists, each once (D-27). */
export function entriesOf(name: string, use: unknown): readonly PluginRecord[] {
	if (!Array.isArray(use)) throw new Refused(`${name}.use is a list.`)
	const entries: PluginRecord[] = []
	for (const value of use) {
		const entry = isObject(value) ? pluginEntries.get(value) : undefined
		if (entry === undefined) {
			throw new Refused(`${name}.use lists a value no plugin's entry returned.`)
		}
		if (entries.some((other) => other.code.name === entry.code.name)) {
			throw new Refused(`${name}.use lists ${entry.code.name} twice.`)
		}
		entries.push(entry)
	}
	return entries
}

export function usedBy(
	model: string,
	use: readonly unknown[],
	fields: Map<string, FieldDefinition>,
	queries: object,
): {
	readonly uses: readonly PluginUse[]
	readonly commands: ReadonlyMap<string, PluginCommand>
	readonly indexes: readonly IndexDefinition[]
} {
	const uses: PluginUse[] = []
	const owners = new Map<string, string>()
	for (const { code, options } of entriesOf(model, use)) {
		if (code.addedFields !== undefined) {
			const built: unknown = Reflect.apply(code.addedFields, undefined, [
				fieldBuilders,
				options,
			])
			addFields(model, built, fields, owners, code.name)
		}
		const given = { name: model, queries, options, plugins: code.plugins }
		const frozen = Object.freeze(given)
		uses.push({ code, model: frozen, hooks: hooksFor(code, frozen) })
	}
	const redirecting = uses.filter((each) => each.code.redirect !== undefined)
	if (redirecting.length > 1) {
		const names = redirecting.map((each) => each.code.name).join(' and ')
		throw new Refused(`${model}: ${names} both redirect delete.`)
	}
	const methods = new Set([...modelMethods, ...Object.keys(queries)])
	return {
		uses,
		commands: commandsOf(model, uses, methods),
		indexes: uses.flatMap(({ code }) => code.addedIndexes),
	}
}

/** Stops startup when `owner` uses a plugin that `plugins` does not hold. */
export function checkInstalled(
	owner: string,
	code: PluginCode,
	plugins: readonly PluginCode[],
): void {
	if (plugins.includes(code)) return
	const { name } = code
	const other = plugins.some((each) => each.name === name)
	throw new Refused(
		other
			? `${owner} uses a ${name} from another definePlugin than the one in plugins.`
			: `${owner} uses ${name}, which is not in plugins.`,
	)
}

/** A model's plugins in the order of `plugins`, each one installed. */
export function installedUses(
	definition: ModelDefinition,
	plugins: readonly PluginCode[],
): readonly PluginUse[] {
	const at = (use: PluginUse) => plugins.indexOf(use.code)
	for (const use of definition.uses) {
		checkInstalled(definition.name, use.code, plugins)
	}
	// A field type's plugin runs its hooks on the model, as if used (D-152).
	const { name, queries } = definition
	const implicit = plugins
		.filter((code) => !definition.uses.some((use) => use.code === code))
		.filter((code) =>
			[...definition.fields.values()].some(
				(field) => field.kind === 'scalar' && field.codec?.plugin === code.name,
			),
		)
		.map((code) => {
			const model = { name, queries, options: {}, plugins: code.plugins }
			const frozen = Object.freeze(model)
			return { code, model: frozen, hooks: hooksFor(code, frozen) }
		})
	return [...definition.uses, ...implicit].toSorted((a, b) => at(a) - at(b))
}
