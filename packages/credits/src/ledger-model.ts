// A ledger model from the developer's definition (D-374, D-377, D-462): an
// ordinary model with the plugin that guards it first in its `use`. Each
// payment plugin builds its own with this, and `creditsPlugin` too.
import type { FieldShapes, IndexShape, ModelUse, PluginTypes } from 'ultimabase'
import { defineModel, Refused } from 'ultimabase'
import { knownKeys } from 'ultimabase/internal'
import type { LedgerKind } from './fields.ts'
import { ledgerFields, ledgerIndexes } from './fields.ts'
import { ledgerModels } from './registry.ts'

/** A model's `use`. */
export type Uses = readonly ModelUse<string, PluginTypes>[]

/** A ledger model's definition, as the plugins read it. */
export type LooseLedger = {
	readonly name: string
	readonly dbName?: string
	readonly use?: Uses
	readonly fields?: Function
	readonly indexes?: readonly IndexShape[]
}

const entries = {
	balance: 'defineBalance',
	history: 'defineCreditHistory',
} as const

// The kernel checks the model the thunk returns.
const isThunk = (value: unknown): value is () => object =>
	typeof value === 'function'

/**
 * Builds a ledger model of `kind`, with `use` first in its `use`; `around`
 * wraps its `defineModel`, for a plugin whose hooks depend on the model.
 */
export function ledgerModel(
	kind: LedgerKind,
	definition: LooseLedger,
	use: ModelUse<string, PluginTypes>,
	around: (define: () => object) => object = (define) => define(),
): object {
	const entry = entries[kind]
	const { name, fields } = definition
	const keys = ['name', 'dbName', 'owner', 'use', 'fields', 'indexes']
	knownKeys(name, definition, keys, 'access, hooks and plugin options')
	const owner: unknown = Reflect.get(definition, 'owner')
	if (!isThunk(owner)) {
		throw new Refused(`${entry}(${name}): owner is () => its model.`)
	}
	const target = owner
	const model = around(() =>
		defineModel<string, FieldShapes, Uses, readonly IndexShape[]>({
			name,
			...(definition.dbName === undefined ? {} : { dbName: definition.dbName }),
			use: [use, ...(definition.use ?? [])],
			fields: (f) => {
				const own: unknown =
					fields === undefined ? {} : Reflect.apply(fields, undefined, [f])
				if (typeof own !== 'object' || own === null) {
					throw new Refused(`${entry}(${name}): fields returns an object.`)
				}
				const adds = ledgerFields(f, kind, target)
				const taken = Object.keys(adds).find((field) =>
					Object.hasOwn(own, field),
				)
				if (taken !== undefined) {
					throw new Refused(
						`${entry}(${name}): ${taken} is a field ${entry} adds.`,
					)
				}
				return { ...own, ...adds }
			},
			indexes: [...ledgerIndexes(kind), ...(definition.indexes ?? [])],
		}),
	)
	ledgerModels.set(model, { kind, owner: target })
	return model
}
