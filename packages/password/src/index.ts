// `@ultimabase/password` (D-113): sign-up and sign-in with an email and a
// password, hashed with Argon2id, the attempts limited.
export type { SignedIn } from './core.ts'
export type { SendEmail } from './email-flows.ts'
export type { Credentials } from './function-inputs.ts'
export type {
	Password,
	PasswordCommands,
	PasswordEntry,
	PasswordOptions,
	SignUpField,
} from './plugin.ts'
export type { Email, EmailKind } from './tokens.ts'
export { password, passwordPlugin } from './plugin.ts'
