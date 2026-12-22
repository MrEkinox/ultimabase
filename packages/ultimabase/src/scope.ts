// The filters one query reads through (D-71, D-86, D-88): the caller's read
// rules and the `beforeFind` of each model the query reaches, run once per
// operation (D-124).
import type { Access } from './access.ts'
import { and } from './access.ts'
import type { Filter } from './adapter.ts'
import { beforeFind, hasHook } from './hooks.ts'
import { commandRunning, outsideCommands } from './plugin-code.ts'
import type { FindOperation } from './model.ts'
import type { Caller } from './rules.ts'
import { Relations, valued } from './relations.ts'
import type { FieldInfo, ModelInfo } from './schema.ts'
import type { Models, Scope, Verb } from './query-where.ts'
import { modelOf } from './query-where.ts'

/**
 * `readable` is synchronous, as the planning that calls it, but `beforeFind`
 * may not be: a model read before its hook ran is recorded, and `ready` runs
 * the hooks so the query can be planned again with their filters.
 */
export class QueryScope implements Scope {
	/** By `operation name`, as `read Post`. */
	private readonly narrowed = new Map<string, Filter | undefined>()
	private readonly wanted = new Map<
		string,
		{
			readonly name: string
			readonly operation: FindOperation
			readonly nested: boolean
		}
	>()
	readonly models: Models
	readonly caller: Caller
	/** `undefined` for Master, which skips access rules (D-48). */
	readonly access: Access | undefined
	private readonly relations: Relations
	readonly viewer: string | undefined

	constructor(models: Models, caller: Caller, access: Access | undefined) {
		this.models = models
		this.caller = caller
		this.access = access
		this.relations = access?.relations ?? new Relations(models, caller)
		this.viewer = this.relations.viewer
	}

	check(model: ModelInfo, field: string, path: string, verb: Verb): void {
		this.access?.check(model, field, path, verb)
	}

	ruled(model: ModelInfo, field: string): boolean {
		return this.access?.ruled(model, field) ?? false
	}

	/**
	 * The rows of `name` the query reads, or the write `operation` targets:
	 * its read rule and `beforeFind`.
	 */
	readable(
		name: string,
		operation: FindOperation = 'read',
	): Filter | undefined {
		return and(this.narrowing(name, operation), this.access?.readable(name))
	}

	related(
		model: ModelInfo,
		field: Extract<FieldInfo, { readonly kind: 'one' | 'many' }>,
	): Filter | undefined {
		// A view read as a value may skip its target's read rule, not its
		// hooks (D-359, D-440). A command reads its root rows only: the rows
		// under them are read as any query reads them (D-89).
		const hooked = this.narrowing(field.target, 'read', true)
		const rows =
			valued(field) && field.options['readRule'] === false
				? hooked
				: and(hooked, this.access?.readable(field.target))
		return and(this.relations.filter(model, field), rows)
	}

	/**
	 * Runs the `beforeFind` hooks of the models read since the last call;
	 * whether one of them narrows, so the query must be planned again.
	 */
	async ready(): Promise<boolean> {
		let narrowed = false
		for (const [key, { name, operation, nested }] of this.wanted) {
			this.wanted.delete(key)
			const model = modelOf(this.models, name)
			const run = async () =>
				beforeFind(this.models, model, this.caller, operation, this.relations)
			const filter = await (nested ? outsideCommands(run) : run())
			this.narrowed.set(key, filter)
			if (filter !== undefined) narrowed = true
		}
		return narrowed
	}

	/**
	 * The rows of `name` a write reaches; `trusted` for a value a hook or a
	 * default wrote, which skips access rules but not `beforeFind` (D-67).
	 */
	async filter(
		name: string,
		trusted: boolean,
		operation: FindOperation = 'read',
	): Promise<Filter | undefined> {
		this.narrowing(name, operation)
		await this.ready()
		return trusted
			? this.narrowing(name, operation)
			: this.readable(name, operation)
	}

	private narrowing(
		name: string,
		operation: FindOperation,
		under = false,
	): Filter | undefined {
		// Apart from the root's only while a command runs: they differ then.
		const nested = under && commandRunning()
		const key = `${operation} ${name}${nested ? ' nested' : ''}`
		if (this.narrowed.has(key)) return this.narrowed.get(key)
		this.wanted.set(key, { name, operation, nested })
		return undefined
	}
}

/**
 * Plans a query, then again once the `beforeFind` hooks it reached ran. Those
 * of `root`, the model it reads, run first: alone, they need no second plan.
 */
export async function planned<T>(
	scope: QueryScope,
	build: () => T,
	root?: ModelInfo,
	operation: FindOperation = 'read',
): Promise<T> {
	if (root && hasHook(root, 'beforeFind')) {
		await scope.filter(root.name, true, operation)
	}
	let built = build()
	while (await scope.ready()) built = build()
	return built
}
