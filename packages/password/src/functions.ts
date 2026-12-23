// password's functions (D-113, D-114): `signUp`, `signIn` and `changePassword`, each
// taking one named input and returning `SignedIn`.
import type { ExposedModel, FunctionShape, OutputSpec } from 'ultimabase'
import { signedInRun } from '@ultimabase/auth'
import { allow, defineFunction, defineType, transaction } from 'ultimabase'
import type { State } from './core.ts'
import {
	attemptOf,
	checkCurrent,
	checkNewFor,
	createUser,
	setPassword,
	signedIn,
	verified,
} from './core.ts'
import type { Mailer } from './email-flows.ts'
import { hashPassword } from './hash.ts'
import { later } from './email-flows.ts'
import type { Property } from './input.ts'
import { requestLimited } from './models.ts'
import {
	changePasswordInput,
	outputSchema,
	signInInput,
	signUpInput,
} from './input.ts'

/** `User.nullable()`, which `ExposedModel.model` holds but does not type. */
function nullable(model: ExposedModel['model']): OutputSpec {
	const make: unknown = Reflect.get(model, 'nullable')
	if (typeof make !== 'function')
		throw new TypeError(`${model.name} is not a model.`)
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a `defineModel` value's `nullable()` (D-109).
	return Reflect.apply(make, model, []) as OutputSpec
}

/**
 * The functions, `signUp` only when sign-up is open; each is public. With a
 * `mailer`, `signUp` sends the verification email (D-117).
 */
export function passwordFunctions(
	stateOf: () => State,
	users: ExposedModel,
	fields: ReadonlyMap<string, Property> | false,
	mailer: Mailer | undefined,
): readonly FunctionShape[] {
	const SignedIn = defineType({
		name: 'SignedIn',
		fields: {
			token: outputSchema<string>({ type: 'string' }),
			expiresAt: outputSchema<Date>({ type: 'string', format: 'date-time' }),
			user: nullable(users.model),
		},
	})
	const signUp = defineFunction({
		name: 'signUp',
		input: signUpInput(fields === false ? new Map() : fields),
		output: SignedIn,
		run: async ({ input: { input }, client }) => {
			const state = stateOf()
			state.auth.needsCookies(client)
			if (client !== undefined) await requestLimited('signUp', client.address)
			const { email, password, ...data } = input
			// A sign-in `onSignIn` refuses leaves no user (D-432).
			const { user, signed } = await transaction(async () => {
				const path = ['input', 'password']
				const made = await createUser(state, email, password, data, path)
				const checked = { userId: made.user.id, stamp: made.stamp }
				return { ...made, signed: await signedIn(state, checked, client) }
			})
			later(state, async () => {
				await mailer?.('verify', user.id, email)
			})
			return signed
		},
	}).with({ access: allow.public })
	const signIn = defineFunction({
		name: 'signIn',
		input: signInInput,
		output: SignedIn,
		run: async ({ input: { input }, client }) => {
			const state = stateOf()
			state.auth.needsCookies(client)
			const { email, password } = input
			const attempt = attemptOf(email, client)
			const checked = await verified(state, email, password, attempt)
			return signedIn(state, checked, client)
		},
	}).with({ access: allow.public })
	const changePassword = defineFunction({
		name: 'changePassword',
		input: changePasswordInput,
		output: SignedIn,
		run: signedInRun(async ({ input: { input }, user, client }) => {
			const state = stateOf()
			state.auth.needsCookies(client)
			const { id } = user
			const attempt = attemptOf(id, client)
			const current = await checkCurrent(id, input.currentPassword, attempt)
			await checkNewFor(state, id, input.newPassword, ['input', 'newPassword'])
			const hash = await hashPassword(input.newPassword)
			const stamp = await setPassword(state, id, hash, current)
			return signedIn(state, { userId: id, stamp }, client)
		}),
	}).with({ access: allow.public })
	return fields === false
		? [signIn, changePassword]
		: [signUp, signIn, changePassword]
}
