// Linked accounts (D-113): one row per way a user signs in, unique on its
// method and the subject that method knows the user by, in each user model's
// copy of `AuthAccount` (D-411).
import type { Field, ModelOf, One, ScalarOptions } from 'ultimabase'
import { AppUser, copyOf, defineModel, master } from 'ultimabase'

const M = { as: master }

type AccountFields = {
	readonly user: One<() => typeof AppUser, { readonly onDelete: 'cascade' }>
	readonly method: Field<string, ScalarOptions<string>>
	readonly subject: Field<string, ScalarOptions<string>>
}

/** auth's own model (D-110), copied for each user model (D-333, D-411). */
export const AuthAccount: ModelOf<'AuthAccount', AccountFields, []> =
	defineModel({
		name: 'AuthAccount',
		fields: (f) => ({
			user: f.one(() => AppUser, { onDelete: 'cascade' }),
			method: f.string(),
			subject: f.string(),
		}),
		indexes: [
			{ fields: ['method', 'subject'], unique: true },
			{ fields: ['user'] },
		],
	})

/** The accounts of the user model `model` (D-411). */
const accounts = (model: string): typeof AuthAccount =>
	copyOf(AuthAccount, model)

/**
 * Links `userId` of `model` to `subject` of `method`; a pair taken in that
 * model is a `UNIQUE_VIOLATION`.
 */
export async function linkAccount(
	model: string,
	userId: string,
	method: string,
	subject: string,
): Promise<void> {
	await accounts(model).create(
		{ data: { user: { connect: { id: userId } }, method, subject } },
		M,
	)
}

/** The user of `model` `subject` of `method` signs in as, if any. */
export async function accountOf(
	model: string,
	method: string,
	subject: string,
): Promise<{ readonly userId: string } | undefined> {
	const [account] = await accounts(model).findMany(
		{
			where: { method, subject },
			include: { user: { select: { id: true } } },
			take: 1,
		},
		M,
	)
	// A user in the trash signs in again once restored (D-333).
	const user = account?.user
	return user === undefined || user === null ? undefined : { userId: user.id }
}

/** The subject `userId` of `model` is known by to `method`, if linked (D-117). */
export async function subjectOf(
	model: string,
	userId: string,
	method: string,
): Promise<string | undefined> {
	const [account] = await accounts(model).findMany(
		{ where: { user: { is: { id: userId } }, method }, take: 1 },
		M,
	)
	return account?.subject
}

/** Unlinks the account of `method` of `userId` of `model`; none is no error (D-162). */
export async function unlinkAccount(
	model: string,
	userId: string,
	method: string,
): Promise<void> {
	await accounts(model).deleteMany(
		{ where: { user: { is: { id: userId } }, method } },
		M,
	)
}
