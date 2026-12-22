// fcm's own model (D-110): one device per session (D-474 point 4).
import type { Field, ModelOf, One, ScalarOptions } from 'ultimabase'
import { AppUser, defineModel, master } from 'ultimabase'

export const M: { readonly as: typeof master } = { as: master }

type DeviceFields = {
	readonly user: One<() => typeof AppUser, { readonly onDelete: 'cascade' }>
	/** The session that registered it (D-407). */
	readonly sessionId: Field<string, ScalarOptions<string>>
	/** Its Firebase installation ID. */
	readonly fid: Field<string, { readonly unique: true }>
}

/** A device a user signed in on, which no transport shows. */
export const FcmDevice: ModelOf<'FcmDevice', DeviceFields, []> = defineModel({
	name: 'FcmDevice',
	fields: (f) => ({
		user: f.one(() => AppUser, { onDelete: 'cascade' }),
		// Not unique: two registered at once are both kept until the next one,
		// rather than one refused.
		sessionId: f.string(),
		fid: f.string({ unique: true }),
	}),
	indexes: [{ fields: ['user'] }, { fields: ['sessionId'] }],
})
