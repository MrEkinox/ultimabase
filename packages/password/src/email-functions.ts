// password's email functions (D-117, D-162), for each user model (D-411):
// `staffRequestPasswordReset`, `staffResetPassword`, `staffVerifyEmail`,
// `staffSendVerificationEmail`, `staffRequestEmailChange` and
// `staffConfirmEmailChange`, there when the application gives `sendEmail`.
import { signedInRun } from '@ultimabase/auth'
import type { FunctionShape, UserFunctions } from 'ultimabase'
import { allow, defineFunction } from 'ultimabase'
import type { State } from './core.ts'
import { attemptOf, checkCurrent } from './core.ts'
import type { Mailer } from './email-flows.ts'
import {
	confirmChange,
	later,
	requestChange,
	requestReset,
	reset,
	sendVerification,
	verifyWith,
} from './email-flows.ts'
import {
	confirmEmailChangeInput,
	requestEmailChangeInput,
	requestResetInput,
	resetPasswordInput,
	verifyEmailInput,
} from './function-inputs.ts'
import { outputSchema } from './input.ts'
import { requestLimited } from './models.ts'

const done = outputSchema<boolean>({ type: 'boolean' })

/** The functions that send an email or redeem its token; each is public. */
export function emailFunctions(
	user: UserFunctions,
	stateOf: () => State,
	mail: Mailer,
): readonly FunctionShape[] {
	const { kind, type } = user
	const requestPasswordReset = defineFunction({
		name: user.name('requestPasswordReset'),
		input: requestResetInput(type),
		output: done,
		run: async ({ input: { input }, client }) => {
			const state = stateOf()
			if (client !== undefined) await requestLimited('reset', client.address)
			// The same answer, and no wait, whether the email has an account;
			// past the account's limit, nothing is sent.
			later(state, async () => {
				await requestReset(state, mail, input.email)
			})
			return true
		},
	}).with({ access: allow.public })
	const resetPassword = defineFunction({
		name: user.name('resetPassword'),
		input: resetPasswordInput(type),
		output: done,
		run: async ({ input: { input } }) => {
			await reset(stateOf(), input.token, input.password, ['input', 'password'])
			return true
		},
	}).with({ access: allow.public })
	const verifyEmail = defineFunction({
		name: user.name('verifyEmail'),
		input: verifyEmailInput(type),
		output: done,
		run: async ({ input: { input } }) => {
			await verifyWith(stateOf(), input.token)
			return true
		},
	}).with({ access: allow.public })
	const sendVerificationEmail = defineFunction({
		name: user.name('sendVerificationEmail'),
		output: done,
		run: signedInRun(kind, async ({ user: self, client }) => {
			if (client !== undefined) await requestLimited('verify', client.address)
			// The user's row, read as Master, holds the field password adds.
			const verified = Reflect.get(self, 'emailVerified') === true
			await sendVerification(stateOf(), mail, self.id, verified)
			return true
		}),
	}).with({ access: allow.public })
	const requestEmailChange = defineFunction({
		name: user.name('requestEmailChange'),
		input: requestEmailChangeInput(type),
		output: done,
		run: signedInRun(kind, async ({ input: { input }, user: self, client }) => {
			const { id } = self
			const state = stateOf()
			// A taken email is told, as at sign-up, and as often (D-353).
			if (client !== undefined)
				await requestLimited('emailChange', client.address)
			const attempt = attemptOf(state, id, client)
			await checkCurrent(state, id, input.currentPassword, attempt)
			await requestChange(state, mail, id, input.newEmail)
			return true
		}),
	}).with({ access: allow.public })
	const confirmEmailChange = defineFunction({
		name: user.name('confirmEmailChange'),
		input: confirmEmailChangeInput(type),
		output: done,
		run: async ({ input: { input } }) => {
			await confirmChange(stateOf(), input.token)
			return true
		},
	}).with({ access: allow.public })
	return [
		requestPasswordReset,
		resetPassword,
		verifyEmail,
		sendVerificationEmail,
		requestEmailChange,
		confirmEmailChange,
	]
}
