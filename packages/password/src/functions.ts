// password's functions (D-113, D-114), for each user model (D-411):
// `userSignUp`, `staffSignIn` and `staffChangePassword`, each taking one named
// input and returning the model's `SignedIn`, `StaffSignedIn`.
import type {
	ExposedModel,
	FunctionShape,
	OutputSpec,
	UserFunctions,
} from 'ultimabase'
import { signedInRun } from '@ultimabase/auth'
import { allow, defineFunction, defineType } from 'ultimabase'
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
import { outputSchema } from './input.ts'
import { requestLimited } from './models.ts'
import {
	changePasswordInput,
	signInInput,
	signUpInput,
} from './function-inputs.ts'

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
	user: UserFunctions,
	stateOf: () => State,
	fields: ReadonlyMap<string, Property> | false,
	mailer: Mailer | undefined,
): readonly FunctionShape[] {
	const { kind, type } = user
	const SignedIn = defineType({
		name: type('SignedIn'),
		fields: {
			token: outputSchema<string>({ type: 'string' }),
			expiresAt: outputSchema<Date>({ type: 'string', format: 'date-time' }),
			user: nullable(user.model.model),
		},
	})
	const signUp = defineFunction({
		name: user.name('signUp'),
		input: signUpInput(type, fields === false ? new Map() : fields),
		output: SignedIn,
		run: async ({ input: { input }, client }) => {
			const state = stateOf()
			state.auth.needsCookies(client)
			if (client !== undefined) await requestLimited('signUp', client.address)
			const { email, password, ...data } = input
			const { user, stamp } = await createUser(state, email, password, data, [
				'input',
				'password',
			])
			if (mailer !== undefined) {
				later(state, async () => {
					await mailer('verify', user.id, email)
				})
			}
			return signedIn(state, { userId: user.id, stamp }, client)
		},
	}).with({ access: allow.public })
	const signIn = defineFunction({
		name: user.name('signIn'),
		input: signInInput(type),
		output: SignedIn,
		run: async ({ input: { input }, client }) => {
			const state = stateOf()
			state.auth.needsCookies(client)
			const { email, password } = input
			const attempt = attemptOf(state, email, client)
			const checked = await verified(state, email, password, attempt)
			return signedIn(state, checked, client)
		},
	}).with({ access: allow.public })
	const changePassword = defineFunction({
		name: user.name('changePassword'),
		input: changePasswordInput(type),
		output: SignedIn,
		run: signedInRun(kind, async ({ input: { input }, user: self, client }) => {
			const state = stateOf()
			state.auth.needsCookies(client)
			const { id } = self
			const attempt = attemptOf(state, id, client)
			await checkCurrent(state, id, input.currentPassword, attempt)
			await checkNewFor(state, id, input.newPassword, ['input', 'newPassword'])
			const hash = await hashPassword(input.newPassword)
			const stamp = await setPassword(state, id, hash)
			return signedIn(state, { userId: id, stamp }, client)
		}),
	}).with({ access: allow.public })
	return fields === false
		? [signIn, changePassword]
		: [signUp, signIn, changePassword]
}
