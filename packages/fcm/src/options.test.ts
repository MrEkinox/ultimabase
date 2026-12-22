// `fcmPlugin()`'s service account (D-474 point 2): a malformed one is
// refused at start, and no message quotes any of it.
import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { isRecord, parsed } from './json.ts'
import { accountOf } from './options.ts'
import { fakeFcm } from './testing.ts'

const { serviceAccount } = fakeFcm()
const account = fieldsOf(serviceAccount)

/** The account's fields, as an object to change. */
function fieldsOf(text: string): Record<string, unknown> {
	const read = parsed(text)
	if (!isRecord(read)) throw new Error('No object.')
	return { ...read }
}

/** The message `accountOf` refuses `options` with. */
function refusal(options: unknown): string {
	try {
		accountOf(options)
	} catch (error) {
		return error instanceof Error ? error.message : ''
	}
	return 'Not refused.'
}

describe('fcmPlugin() options', () => {
	it('reads the JSON key the Firebase console downloads', () => {
		expect(accountOf({ serviceAccount })).toMatchObject({
			projectId: account['project_id'],
			email: account['client_email'],
		})
	})

	it('takes an unset variable', () => {
		expect(accountOf({ serviceAccount: undefined })).toBeUndefined()
	})

	it('refuses what is no service account, without quoting it', () => {
		const text = `fcmPlugin(): serviceAccount is not the text of a service account's JSON key.`
		for (const wrong of ['', 'secret', '"secret"', '["secret"]', account]) {
			expect(refusal({ serviceAccount: wrong })).toBe(text)
		}
		for (const name of ['project_id', 'client_email', 'private_key']) {
			const { [name]: _, ...rest } = account
			for (const wrong of [rest, { ...account, [name]: '' }]) {
				expect(refusal({ serviceAccount: JSON.stringify(wrong) })).toBe(
					`fcmPlugin(): serviceAccount has no ${name}.`,
				)
			}
		}
		const { privateKey } = generateKeyPairSync('ed25519')
		for (const key of [
			'secret',
			privateKey.export({ type: 'pkcs8', format: 'pem' }),
		]) {
			const wrong = JSON.stringify({ ...account, private_key: key })
			expect(refusal({ serviceAccount: wrong })).toBe(
				"fcmPlugin(): serviceAccount's private_key is not an RSA private key in PEM.",
			)
		}
	})

	it('refuses an option it does not know', () => {
		expect(refusal({ serviceAccount, topic: 'news' })).toBe(
			'fcmPlugin() takes no topic.',
		)
		expect(refusal(undefined)).toBe('fcmPlugin() takes an object.')
	})
})
