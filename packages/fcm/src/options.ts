// `fcmPlugin`'s options, checked at start (D-474 point 2): a malformed
// service account is refused, and no message quotes any of it.
import type { KeyObject } from 'node:crypto'
import { createPrivateKey } from 'node:crypto'
import { Refused } from 'ultimabase'
import { at, isRecord, parsed } from './json.ts'

/** What `fcmPlugin` takes. */
export interface FcmOptions {
	/**
	 * The text of the JSON key downloaded from the Firebase console, under
	 * Project settings, Service accounts. `undefined`, as an unset variable:
	 * nothing is registered or sent.
	 */
	readonly serviceAccount: string | undefined
}

/** A service account, ready to sign. */
export interface ServiceAccount {
	readonly projectId: string
	readonly email: string
	readonly key: KeyObject
}

const entry = 'fcmPlugin()'

function keyOf(pem: string): KeyObject | undefined {
	try {
		const key = createPrivateKey(pem)
		return key.asymmetricKeyType === 'rsa' ? key : undefined
	} catch {
		return undefined
	}
}

/** The service account, checked; `undefined` when none is set. */
export function accountOf(options: unknown): ServiceAccount | undefined {
	if (!isRecord(options)) throw new Refused(`${entry} takes an object.`)
	for (const key of Object.keys(options)) {
		if (key !== 'serviceAccount') {
			throw new Refused(`${entry} takes no ${key}.`)
		}
	}
	const { serviceAccount } = options
	if (serviceAccount === undefined) return undefined
	const account =
		typeof serviceAccount === 'string' ? parsed(serviceAccount) : undefined
	if (!isRecord(account)) {
		throw new Refused(
			`${entry}: serviceAccount is not the text of a service account's JSON key.`,
		)
	}
	const read = (name: string): string => {
		const value = at(account, name)
		if (typeof value === 'string' && value !== '') return value
		throw new Refused(`${entry}: serviceAccount has no ${name}.`)
	}
	const projectId = read('project_id')
	const email = read('client_email')
	const key = keyOf(read('private_key'))
	if (key === undefined) {
		throw new Refused(
			`${entry}: serviceAccount's private_key is not an RSA private key in PEM.`,
		)
	}
	return { projectId, email, key }
}
