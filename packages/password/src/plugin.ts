// `passwordPlugin()` and `password()` (D-113): a sign-in method, an ordinary
// plugin with its functions, its models, its commands and its options.
import type { Auth, AuthApi } from '@ultimabase/auth'
import { authPlugin } from '@ultimabase/auth'
import type {
	CallerRule,
	Client,
	ExposedModel,
	Field,
	Hidden,
	Payload,
	PluginOf,
	PluginTypes,
	Queries,
	QueryOptions,
	Register,
	UseOf,
	UserOf,
} from 'ultimabase'
import { allow, anyOf, definePlugin, master, Refused } from 'ultimabase'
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
import type { Credentials, Property } from './input.ts'
import { emailOf, passwordOf, valid } from './input.ts'
import { PasswordAttempt, PasswordHash, PasswordRequest } from './models.ts'
import { warnUnchosen } from './new-password.ts'
import { signUpData, signUpFields } from './sign-up.ts'
import { PasswordToken } from './tokens.ts'

/** The user fields a sign-up may take; any name before the user is registered. */
export type UserField = Register extends { readonly user: unknown }
	? Extract<
			Exclude<keyof UserOf<Register>, 'id' | 'createdAt' | 'updatedAt'>,
			string
		>
	: string

export interface PasswordOptions {
	/** The user fields `signUp` takes besides the email and the password; `false` closes sign-up. */
	readonly signUp?: readonly UserField[] | false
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

/** The options of `password()` in a user model's `use`. */
export interface PasswordEntryOptions {
	/**
	 * Who besides the user and Master reads `email` and `passwordSetAt`; the
	 * callers it allows filter and sort on them (D-447).
	 */
	readonly readEmail?: CallerRule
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
	readonly options: PasswordEntryOptions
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
const states = new WeakMap<AuthApi, State>()
/** The `create` of each model whose `use` lists `password()`. */
const using = new WeakSet<object>()

function stateOf(auth: AuthApi): State {
	const state = states.get(auth)
	if (state === undefined) throw new Error('password has not started.')
	return state
}

/** The one model whose `use` lists `password()`. */
function usersOf(models: readonly ExposedModel[]): ExposedModel {
	// oxlint-disable-next-line typescript/unbound-method -- compared by identity, never called.
	const users = models.filter(({ queries }) => using.has(queries.create))
	const [first, second] = users
	if (first === undefined) {
		throw new Refused(
			'passwordPlugin() needs the user model to list it: add `use: [password()]` to defineUser.',
		)
	}
	if (second !== undefined) {
		throw new Refused(
			`${first.schema.name} and ${second.schema.name} both use password(): only the user model does.`,
		)
	}
	return first
}

/** The user model and the sign-up fields, `false` when sign-up is closed. */
function configOf(
	options: PasswordOptions,
	models: readonly ExposedModel[],
): {
	readonly users: ExposedModel
	readonly fields: ReadonlyMap<string, Property> | false
} {
	const users = usersOf(models)
	const listed = options.signUp ?? []
	const fields = listed === false ? false : signUpFields(users, listed)
	return { users, fields }
}

const definition = definePlugin<Password>({
	name: 'password',
	manifest,
	requires: { auth: authPlugin },
	models: [PasswordHash, PasswordAttempt, PasswordRequest, PasswordToken],
	addedFields: (f, { readEmail }) => {
		const read =
			readEmail === undefined
				? readsEmail
				: anyOf(readsEmail, allow.caller(readEmail))
		return {
			// Only Master confirms an email: rules read it (D-117).
			emailVerified: f.boolean({ default: false }).with({
				access: { create: () => false, update: () => false },
			}),
			// Only Master writes it; the hooks keep the account in step (D-162).
			email: f.string({ optional: true, unique: true }).with({
				access: { read, create: () => false, update: () => false },
			}),
			// Only Master writes it; password sets it with the password (D-169).
			passwordSetAt: f.dateTime({ optional: true }).with({
				access: { read, create: () => false, update: () => false },
			}),
		}
	},
	hooks: {
		// The email and the password account stay one (D-162).
		beforeCreate: ({ data }) => {
			creating(data)
		},
		afterCreate: async ({ record, plugins }) => {
			await created(stateOf(plugins.auth), record)
		},
		beforeUpdate: async ({ record, data, plugins }) => {
			await updating(stateOf(plugins.auth), record, data)
		},
		afterUpdate: async ({ record, previous, plugins }) => {
			await updated(stateOf(plugins.auth), record, previous)
		},
		afterUpdateCommit: async ({ record, previous, plugins }) => {
			await committed(stateOf(plugins.auth), record, previous)
		},
		// The user's hash and tokens cascade (D-333); the emails it was
		// sent are counted by its id (D-117).
		afterDelete: async ({ record }) => {
			const kind = { in: ['email' as const, 'reset' as const] }
			const where = { kind, subject: record.id }
			await PasswordRequest.deleteMany({ where }, M)
		},
	},
	commands: ({ queries, plugins }) => {
		using.add(queries.create)
		return {
			signUp: async ({ email, password, data }, options) => {
				const state = stateOf(plugins.auth)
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
				const state = stateOf(plugins.auth)
				const subject = valid(emailOf, email, 'email')
				const client = options?.client
				const attempt = attemptOf(subject, client)
				const checked = await verified(state, subject, password, attempt)
				const opened = await signedIn(state, checked, client)
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the user model's row, read by its own queries.
				return opened as SignedIn<UserRow<Password['addedFields']>>
			},
			setPassword: async ({ id, password }, options) => {
				plugins.auth.selfOrMaster(options?.as, id, 'setPassword')
				const state = stateOf(plugins.auth)
				const checked = valid(passwordOf, password, 'password')
				await checkNewFor(state, id, checked)
				await setPassword(state, id, await hashPassword(checked))
			},
			checkPassword: async ({ id, password }, options) => {
				plugins.auth.selfOrMaster(options?.as, id, 'checkPassword')
				const client = options?.client
				// Counted without a client too: the check guards an action (D-161).
				await checkCurrent(
					id,
					password,
					attemptOf(id, client) ?? { subject: id },
				)
			},
			...emailCommands(() => stateOf(plugins.auth)),
		}
	},
	// The functions are built before the APIs (D-89): they read the state
	// when they run, and `api` stores it once auth's API exists.
	api: ({ options, plugins, models, logger }) => {
		const { users, fields } = configOf(options, models)
		const signUp = fields === false ? false : new Set(fields.keys())
		const { auth } = plugins
		states.set(auth, {
			auth,
			users,
			signUp,
			logger,
			sending: new Set(),
			sendEmail: options.sendEmail,
			breached: options.breached === true,
		})
		warnUnchosen(options.breached, logger)
	},
	// The emails under way still query: they end before the database closes.
	stop: async ({ plugins }) => {
		await sentWithin(stateOf(plugins.auth))
	},
	functions: ({ options, plugins, models }) => {
		const { users, fields } = configOf(options, models)
		const state = () => stateOf(plugins.auth)
		const { sendEmail } = options
		const mailer =
			sendEmail === undefined ? undefined : mailerOf(state, sendEmail)
		return [
			...passwordFunctions(state, users, fields, mailer),
			...(mailer === undefined ? [] : emailFunctions(state, mailer)),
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
