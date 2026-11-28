// auth's `define<Kind>` entry (D-13, D-62, D-411): a user model, an ordinary
// model with auth first in its `use`, and its kind.
import type {
	FieldShapes,
	IndexShape,
	ModelFields,
	ModelIndexes,
	ModelOf,
	ModelUse,
	ModelUses,
	PluginTypes,
	UserKind,
} from 'ultimabase'
import { defineModel } from 'ultimabase'
import { setUserKind } from 'ultimabase/internal'
import { authUse, userModels } from './plugin.ts'
import type { Auth } from './types.ts'

type Uses = readonly ModelUse<string, PluginTypes>[]
/** The user model's `use`: auth first, then the developer's plugins. */
type WithAuth<U extends Uses> = readonly [ModelUse<'auth', Auth>, ...U]

/**
 * A user model (D-62, D-411): its users sign in, and its callers are of its
 * kind, its name in lower camel case unless `kind` names another.
 */
export function defineUser<
	const N extends string,
	const F extends FieldShapes,
	const U extends Uses = [],
	const X extends readonly IndexShape[] = [],
	const K extends string = Uncapitalize<N>,
>(definition: {
	readonly name: N
	/** Its callers' kind, a word in lower camel case: `'staff'`. */
	readonly kind?: K
	/** The stored table's or collection's name (D-63). */
	readonly dbName?: string
	readonly use?: ModelUses<U, F, WithAuth<U>>
	readonly fields: ModelFields<F, WithAuth<U>>
	readonly indexes?: ModelIndexes<X, F, WithAuth<U>>
}): ModelOf<N, F, WithAuth<U>, X> & UserKind<K> {
	const { kind, ...rest } = definition
	const use: Uses = [authUse(), ...(definition.use ?? [])]
	const model: object = defineModel<N, F, Uses, X>({
		...rest,
		use,
	})
	if (kind !== undefined) setUserKind(model, kind)
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- defineModel's own model, with auth in its use and its kind written; an omitted `use` leaves `U` at its default only when nobody passes it (D-62, D-411).
	const user = model as ModelOf<N, F, WithAuth<U>, X> & UserKind<K>
	userModels.set(model, user.nullable())
	return user
}
