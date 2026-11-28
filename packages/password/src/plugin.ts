// `passwordPlugin()` and `password()` (D-113): a sign-in method, an ordinary
// plugin with its functions, its models, its commands and its options.
import type { Auth, AuthApi } from '@ultimabase/auth'
import { authPlugin } from '@ultimabase/auth'
import type {
	Client,
	ExposedModel,
	Field,
	Hidden,
	Payload,
	PluginOf,
	PluginTypes,
	Queries,
	QueryOptions,
	UseOf,
	UserFunctions,
} from 'ultimabase'
import { copyOf, definePlugin, master, Refused } from 'ultimabase'
import manifest from '../package.json' with { type: 'json' }
import type { SignedIn, State } from './core.ts'
import {
	attemptOf,
	checkCurrent,
	checkNewFor,
	createUser,
	setPassword,
	signedIn,
	verified,
} from './core.ts'
import {
	created,
	committed,
	creating,
	readsEmail,
	updated,
	updating,
} from './email-field.ts'
import type { EmailCommands } from './email-commands.ts'
import { emailCommands } from './email-commands.ts'
import type { SendEmail } from './email-flows.ts'
import { mailerOf, sentWithin } from './email-flows.ts'
import { hashPassword } from './hash.ts'
import { emailFunctions } from './email-functions.ts'
import { passwordFunctions } from './functions.ts'
import type { Credentials } from './function-inputs.ts'
import type { Property } from './input.ts'
import { emailOf, passwordOf, valid } from './input.ts'
import { PasswordAttempt, PasswordHash, PasswordRequest } from './models.ts'
import { warnUnchosen } from './new-password.ts'
import { signUpData, signUpFields } from './sign-up.ts'
import { PasswordToken } from './tokens.ts'

/** A field a model's sign-up may take; any name while the fields are unknown. */
export type SignUpField<F> = unknown extends F
	? string
	: Exclude<
			Extract<keyof F, string>,
			| 'id'
			| 'createdAt'
			| 'updatedAt'
			| 'email'
			| 'password'
			| 'emailVerified'
			| 'passwordSetAt'
		>

/** A user model's `password()` entry (D-411). */
export interface PasswordEntry<F = unknown> {
	/** The fields `signUp` takes besides the email and the password; `false` closes sign-up. */
	readonly signUp?: readonly SignUpField<F>[] | false
}

export interface PasswordOptions {
	/**
	 * Sends an email that carries a token: a reset or a verification link
	 * the application writes. Without it, no function sends one (D-117).
	 */
	readonly sendEmail?: SendEmail
	/**
	 * Refuses a new password that appears in a known data breach, asking
	 * Have I Been Pwned with 5 characters of its SHA-1; off by default (D-209).
	 */
	readonly breached?: boolean
}

/** A transport's client, which counts the attempt and gets the cookie (D-115). */
type SignInOptions = QueryOptions & { readonly client?: Client | undefined }
type CreateData<F> = Parameters<Queries<F>['create']>[0]['data']
type UserRow<F> = Payload<F, {}>

/** password's commands on the user model (D-113, D-198). */
export interface PasswordCommands<F> extends EmailCommands {
	/** Creates the user, its account and its hash; opens no session. */
	signUp(
		args: Credentials & { readonly data: CreateData<F> },
		options?: QueryOptions,
	): Promise<UserRow<F>>
	/**
	 * Opens a session; with a `client`, counted and with its cookie as the
	 * signIn function, otherwise never limited.
	 */
	signIn(
		args: Credentials,
		options?: SignInOptions,
	): Promise<SignedIn<UserRow<F>>>
	/**
	 * Replaces the password and ends every session, as Master or as the user.
	 * It takes no current password: check the user's intent first, as
	 * changePassword does.
	 */
	setPassword(
		args: { readonly id: string; readonly password: string },
		options?: QueryOptions,
	): Promise<void>
	/**
	 * Checks the user's current password before a sensitive action, as
	 * Master or as the user; opens no session. Always counted: with a
	 * `client` as changePassword, otherwise 10 failures per user (D-161).
	 */
	checkPassword(
		args: { readonly id: string; readonly password: string },
		options?: SignInOptions,
	): Promise<void>
}

/** password's types (D-57). */
export interface Password extends PluginTypes {
	readonly name: 'password'
	readonly requires: Auth
	/** A refused new password's issue (D-224). */
	readonly issues: 'PASSWORD_LENGTH' | 'PASSWORD_IS_EMAIL' | 'PASSWORD_BREACHED'
	readonly appOptions: PasswordOptions
	readonly options: PasswordEntry<this['fields']>
	readonly addedFields: {
		readonly emailVerified: Field<boolean, { readonly default: false }>
		/** The password account's email (D-162). */
		readonly email: Field<
			string | null,
			{ readonly optional: true; readonly unique: true }
		> &
			Hidden
		/** When the password was last set (D-169). */
		readonly passwordSetAt: Field<Date | null, { readonly optional: true }> &
			Hidden
	}
	readonly commands: PasswordCommands<this['fields']>
}

const M = { as: master }
/** Each user model's state, by auth's API and the model's name (D-411). */
const states = new WeakMap<AuthApi, ReadonlyMap<string, State>>()
/** The `password()` entry of each model whose `use` lists it, by its `create`. */
const entries = new WeakMap<object, PasswordEntry>()

function stateOf(auth: AuthApi, name: string): State {
	const state = states.get(auth)?.get(name)
	if (state === undefined) throw new Error('password has not started.')
	return state
}

/** The user models whose `use` lists `password()`, each with its kind. */
function usersOf(
	models: readonly ExposedModel[],
): readonly (readonly [ExposedModel, string])[] {
	// None listing password stops startup before: its models are copied for
	// each user model that does (D-411).
	return models.filter(({ used }) => used).map((users) => {
		const { schema, kind } = users
		if (kind !== undefined) return [users, kind] as const
		throw new Refused(
			`${schema.name} uses password(): declare it with defineUser.`,
		)
	})
}

/** A user model's sign-up fields, `false` when its sign-up is closed. */
function fieldsOf(users: ExposedModel): ReadonlyMap<string, Property> | false {
	// oxlint-disable-next-line typescript/unbound-method -- a key, never called.
	const listed = entries.get(users.queries.create)?.signUp ?? []
	return listed === false ? false : signUpFields(users, listed)
}

const definition = definePlugin<Password>({
	name: 'password',
	manifest,
	requires: { auth: authPlugin },
	models: [PasswordHash, PasswordAttempt, PasswordRequest, PasswordToken],
	addedFields: (f) => ({
		// Only Master confirms an email: rules read it (D-117).
		emailVerified: f.boolean({ default: false }).with({
			access: { create: () => false, update: () => false },
		}),
		// Only Master writes it; the hooks keep the account in step (D-162).
		email: f.string({ optional: true, unique: true }).with({
			access: { read: readsEmail, create: () => false, update: () => false },
		}),
		// Only Master writes it; password sets it with the password (D-169).
		passwordSetAt: f.dateTime({ optional: true }).with({
			access: { read: readsEmail, create: () => false, update: () => false },
		}),
	}),
	hooks: {
		// The email and the password account stay one (D-162).
		beforeCreate: ({ data }) => {
			creating(data)
		},
		afterCreate: async ({ name, record, plugins }) => {
			await created(stateOf(plugins.auth, name), record)
		},
		beforeUpdate: async ({ name, record, data, plugins }) => {
			await updating(stateOf(plugins.auth, name), record, data)
		},
		afterUpdate: async ({ name, record, previous, plugins }) => {
			await updated(stateOf(plugins.auth, name), record, previous)
		},
		afterUpdateCommit: async ({ name, record, previous, plugins }) => {
			await committed(stateOf(plugins.auth, name), record, previous)
		},
		// The user's hash and tokens cascade (D-333); the emails it was
		// sent are counted by its model and id (D-117, D-411).
		afterDelete: async ({ name, record }) => {
			const where = { kind: 'email', subject: `${name}:${record.id}` }
			await PasswordRequest.deleteMany({ where }, M)
		},
	},
	commands: ({ name, queries, options: entry, plugins }) => {
		// oxlint-disable-next-line typescript/unbound-method -- a key, never called.
		entries.set(queries.create, entry)
		const state = () => stateOf(plugins.auth, name)
		return {
			signUp: async ({ email, password, data }, options) => {
				const state = stateOf(plugins.auth, name)
				const checked = signUpData(state, data, options?.as)
				const { user } = await createUser(
					state,
					valid(emailOf, email, 'email'),
					valid(passwordOf, password, 'password'),
					checked,
				)
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the user model's row, created by its own queries.
				return user as UserRow<Password['addedFields']>
			},
			signIn: async ({ email, password }, options) => {
				const state = stateOf(plugins.auth, name)
				const subject = valid(emailOf, email, 'email')
				const client = options?.client
				const attempt = attemptOf(state, subject, client)
				const checked = await verified(state, subject, password, attempt)
				const opened = await signedIn(state, checked, client)
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the user model's row, read by its own queries.
				return opened as SignedIn<UserRow<Password['addedFields']>>
			},
			setPassword: async ({ id, password }, options) => {
				plugins.auth.selfOrMaster(options?.as, name, id, 'setPassword')
				const state = stateOf(plugins.auth, name)
				const checked = valid(passwordOf, password, 'password')
				await checkNewFor(state, id, checked)
				await setPassword(state, id, await hashPassword(checked))
			},
			checkPassword: async ({ id, password }, options) => {
				plugins.auth.selfOrMaster(options?.as, name, id, 'checkPassword')
				const state = stateOf(plugins.auth, name)
				const client = options?.client
				// Counted without a client too: the check guards an action (D-161).
				const attempt = attemptOf(state, id, client) ?? {
					subject: `${name}:${id}`,
				}
				await checkCurrent(state, id, password, attempt)
			},
			...emailCommands(state),
		}
	},
	// The functions are built before the APIs (D-89): they read the state
	// when they run, and `api` stores it once auth's API exists.
	api: ({ options, plugins, models, logger }) => {
		const { auth } = plugins
		const shared = {
			auth,
			logger,
			sending: new Set<Promise<void>>(),
			sendEmail: options.sendEmail,
			breached: options.breached === true,
		}
		const built = new Map<string, State>()
		for (const [users, kind] of usersOf(models)) {
			const { name } = users.schema
			const fields = fieldsOf(users)
			built.set(name, {
				...shared,
				name,
				kind,
				users,
				hashes: copyOf(PasswordHash, name),
				tokens: copyOf(PasswordToken, name),
				signUp: fields === false ? false : new Set(fields.keys()),
			})
		}
		states.set(auth, built)
		warnUnchosen(options.breached, logger)
	},
	// The emails under way still query: they end before the database closes.
	stop: async ({ plugins }) => {
		const [state] = states.get(plugins.auth)?.values() ?? []
		if (state !== undefined) await sentWithin(state)
	},
	userFunctions: (user: UserFunctions, { options, plugins }) => {
		const { name } = user.model.schema
		const state = () => stateOf(plugins.auth, name)
		const { sendEmail } = options
		const mailer =
			sendEmail === undefined ? undefined : mailerOf(state, sendEmail)
		return [
			...passwordFunctions(user, state, fieldsOf(user.model), mailer),
			...(mailer === undefined ? [] : emailFunctions(user, state, mailer)),
		]
	},
})

/**
 * The password sign-in method; it requires `authPlugin()`.
 *
 * Known and kept (D-115): `signUp` refuses a taken email with
 * `UNIQUE_VIOLATION`, which tells that the email has an account until email
 * verification can hide it; a hundred failures on one account within 15
 * minutes, from any addresses, lock it for everyone, and a hundred from one
 * address lock that address out of every account (D-114); `SignedIn`
 * holds the token even when the cookie is set.
 */
export const passwordPlugin: PluginOf<Password> = definition.plugin
/** The user model's entry: its commands, and its hash deleted with it. */
export const password: UseOf<Password> = definition.use
