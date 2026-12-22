// `memory()` with fake `migrations` (D-105): the snapshot lists each model's
// fields, and the plan adds or removes models and fields.
import type {
	Adapter,
	Logger,
	Run,
	Schema,
	Statement,
	Stored,
} from '../index.ts'
import { memory, MigrationFailed } from '../index.ts'

export type FakeState = {
	stored: Stored | undefined
	runs: Run[]
	/** A statement's SQL, or a text in a file, the database refuses. */
	refuses?: string
	/** It refuses as a table another session holds, and so does a reset. */
	locked?: boolean
	/** The host of a database on another machine. */
	remote?: string
	/** What each planned statement says, in place of its own messages. */
	says?: Pick<Statement, 'loses' | 'tries' | 'note'>
	/** The rows each insert, update or delete of a deployed file changes. */
	rows?: number
}

type Models = { readonly [model: string]: readonly string[] }

function modelsOf(value: unknown): Models {
	const models: unknown =
		typeof value === 'object' && value !== null
			? Reflect.get(value, 'models')
			: undefined
	if (typeof models !== 'object' || models === null) {
		throw new Error('Not a fake snapshot.')
	}
	const read: Record<string, string[]> = {}
	for (const [name, fields] of Object.entries(models)) {
		if (!Array.isArray(fields)) throw new Error('Not a fake snapshot.')
		read[name] = fields.map(String)
	}
	return read
}

const snapshot = (schema: Schema): unknown => ({
	models: Object.fromEntries(
		schema.models.map((model) => [
			model.name,
			model.fields.map((field) => field.name),
		]),
	),
})

function plan(from: unknown, to: unknown): Statement[] {
	const before = from === undefined ? {} : modelsOf(from)
	const after = modelsOf(to)
	const statements: Statement[] = []
	const created = Object.keys(after).filter((model) => !(model in before))
	for (const [model, fields] of Object.entries(before)) {
		const now = after[model]
		if (now === undefined) {
			// Every created model may be its new name, in two statements.
			statements.push({
				sql: `drop ${model}`,
				model,
				does: 'removed',
				loses: `removing ${model} deletes its rows`,
				...(created.length === 0
					? {}
					: {
							rename: {
								dbName: model,
								to: created.map((twin) => ({
									name: twin,
									sql: [`rename ${model} to ${twin}`, `rekey ${twin}`],
								})),
							},
						}),
			})
			continue
		}
		const fresh = now.filter((field) => !fields.includes(field))
		// Every added field may be a removed one's new name.
		for (const field of fields.filter((given) => !now.includes(given))) {
			statements.push({
				sql: `drop ${model}.${field}`,
				model,
				does: `removed ${field}`,
				loses: `removing "${model}.${field}" deletes data`,
				...(fresh.length === 0
					? {}
					: {
							rename: {
								dbName: field,
								to: fresh.map((twin) => ({
									name: `${model}.${twin}`,
									sql: [`rename ${field} to ${twin}`],
								})),
							},
						}),
			})
		}
		for (const field of fresh) {
			statements.push({
				sql: `add ${model}.${field}`,
				model,
				does: `added ${field}`,
				tries: `adding "${model}.${field}" fails when ${model} holds rows`,
			})
		}
	}
	for (const model of created) {
		statements.push({ sql: `create ${model}`, model, does: 'created' })
	}
	return statements
}

/** The statements of a file, comment lines left out. */
const statementsOf = (sql: string): string[] =>
	sql
		.split(';')
		.map((part) =>
			part
				.split('\n')
				.filter((line) => !line.startsWith('--'))
				.join('\n')
				.trim(),
		)
		.filter((part) => part !== '')

/** The states configs share with the tests that write them, by name. */
export const states = new Map<string, FakeState>()

export function fakeState(name?: string): FakeState {
	const known = name === undefined ? undefined : states.get(name)
	if (known !== undefined) return known
	const state: FakeState = { stored: undefined, runs: [] }
	if (name !== undefined) states.set(name, state)
	return state
}

export function migrating(state: FakeState = fakeState()): Adapter {
	return {
		...memory(),
		migrations: {
			snapshot,
			plan: (from, schema) =>
				plan(from, snapshot(schema)).map((statement) => ({
					...statement,
					...state.says,
				})),
			stored: async () => state.stored,
			apply: async (run, counted) => {
				state.runs.push(run)
				const applied = [...(state.stored?.applied ?? [])]
				if (run.kind === 'sync') {
					const refused = run.statements.find(
						(statement) => statement.sql === state.refuses,
					)
					if (refused !== undefined) {
						throw new MigrationFailed(
							refused.sql,
							state.locked === true
								? 'held past lock_timeout'
								: 'a row breaks it',
							state.locked,
						)
					}
					state.stored = { snapshot: run.to, by: 'sync', applied }
					return
				}
				for (const { name, sql, checksum, schema } of run.files) {
					if (state.refuses !== undefined && sql.includes(state.refuses)) {
						throw new MigrationFailed(name, 'a row breaks it')
					}
					for (const statement of statementsOf(sql)) {
						const [command = ''] = statement.split(' ', 1)
						if (state.rows === undefined) break
						if (!/^(?:insert|update|delete)$/u.test(command)) continue
						counted?.({
							at: name,
							statement,
							command: command.toUpperCase(),
							rows: state.rows,
						})
					}
					applied.push({
						name,
						checksum,
						...(schema === undefined ? {} : { schema }),
					})
					state.stored = {
						snapshot: state.stored?.snapshot,
						by: 'deploy',
						applied: [...applied],
					}
				}
				state.stored = { snapshot: run.to, by: 'deploy', applied }
			},
			reset: async () => {
				if (state.locked === true) {
					throw new MigrationFailed(
						'drop Locker',
						'held past lock_timeout',
						true,
					)
				}
				const was = state.stored?.snapshot
				state.stored = undefined
				return was === undefined ? [] : Object.keys(modelsOf(was))
			},
			...(state.remote === undefined ? {} : { remote: state.remote }),
		},
	}
}

/** The lines of the loggers configs record, by name. */
export const logs = new Map<string, string[]>()

/** A logger that keeps its `info` and `warn` messages, under `name` if given. */
export function recording(
	name?: string,
): Logger & { readonly lines: string[] } {
	const lines: string[] = []
	if (name !== undefined) logs.set(name, lines)
	const logger: Logger & { readonly lines: string[] } = {
		lines,
		info: (first: string | object, message?: string) => {
			lines.push(typeof first === 'string' ? first : (message ?? ''))
		},
		warn: (first: string | object, message?: string) => {
			lines.push(typeof first === 'string' ? first : (message ?? ''))
		},
		error: () => undefined,
		child: () => logger,
	}
	return logger
}
