// The functions' named inputs (D-113, D-117, D-162), each typed after its
// user model: `StaffSignInInput` over GraphQL for the kind `staff` (D-411).
import type { Input, Property } from './input.ts'
import { emailOf, namedInput, passwordOf, property, text } from './input.ts'

const string = { type: 'string' }
const email = property(emailOf, { type: 'string', format: 'email' })

/** A type's name for the user model, `SignIn` as `StaffSignIn` (D-411). */
export type TypeName = (base: string) => string

/** What `signIn` and `User.signIn` take. */
export type Credentials = { readonly email: string; readonly password: string }

type ChangePassword = {
	readonly currentPassword: string
	readonly newPassword: string
}
type SignUp = Credentials & { readonly [field: string]: unknown }

export const signInInput = (type: TypeName): Input<Credentials> =>
	namedInput(
		type('SignIn'),
		new Map([
			['email', email],
			['password', property(text, string)],
		]),
	)

export const changePasswordInput = (type: TypeName): Input<ChangePassword> =>
	namedInput(
		type('ChangePassword'),
		new Map([
			['currentPassword', property(text, string)],
			['newPassword', property(passwordOf, string)],
		]),
	)

type ResetPassword = { readonly token: string; readonly password: string }

/** What `requestPasswordReset` takes (D-117). */
export const requestResetInput = (
	type: TypeName,
): Input<{ readonly email: string }> =>
	namedInput(type('RequestPasswordReset'), new Map([['email', email]]))

/** What `resetPassword` takes: the email's token and the new password (D-117). */
export const resetPasswordInput = (type: TypeName): Input<ResetPassword> =>
	namedInput(
		type('ResetPassword'),
		new Map([
			['token', property(text, string)],
			['password', property(passwordOf, string)],
		]),
	)

/** What `verifyEmail` takes: the email's token (D-117). */
export const verifyEmailInput = (
	type: TypeName,
): Input<{ readonly token: string }> =>
	namedInput(type('VerifyEmail'), new Map([['token', property(text, string)]]))

type RequestEmailChange = {
	readonly newEmail: string
	readonly currentPassword: string
}

/** What `requestEmailChange` takes: the new email and the password (D-162). */
export const requestEmailChangeInput = (
	type: TypeName,
): Input<RequestEmailChange> =>
	namedInput(
		type('RequestEmailChange'),
		new Map([
			['newEmail', email],
			['currentPassword', property(text, string)],
		]),
	)

/** What `confirmEmailChange` takes: the email's token (D-162). */
export const confirmEmailChangeInput = (
	type: TypeName,
): Input<{ readonly token: string }> =>
	namedInput(
		type('ConfirmEmailChange'),
		new Map([['token', property(text, string)]]),
	)

/** The email, the password and the listed user fields, by their names. */
export const signUpInput = (
	type: TypeName,
	fields: ReadonlyMap<string, Property>,
): Input<SignUp> =>
	namedInput(
		type('SignUp'),
		new Map([
			['email', email],
			['password', property(passwordOf, string)],
			...fields,
		]),
	)
