// RevenueCat's posts to the webhook, as a test makes them: signed as
// RevenueCat signs them (D-457 point 4), each event once.
import { createHmac } from 'node:crypto'
import type { CustomerEvent } from './api.ts'

/** The signature header RevenueCat sends with `payload` (D-457 point 4). */
export function signature(
	payload: string,
	secret: string,
	at: number = Date.now(),
): string {
	const t = String(Math.floor(at / 1000))
	const v1 = createHmac('sha256', secret)
		.update(`${t}.${payload}`)
		.digest('hex')
	return `t=${t},v1=${v1}`
}

/** Posts `payload` to the plugin's webhook at `url`, signed. */
export const postEvent = async (
	url: string,
	payload: string,
	options: { readonly secret: string; readonly path?: string | undefined },
): Promise<Response> =>
	fetch(`${url}${options.path ?? '/webhooks/revenuecat'}`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-revenuecat-webhook-signature': signature(payload, options.secret),
		},
		body: payload,
	})

/**
 * Posts the events `posted` does not name, in order, and names them there;
 * throws when the webhook refuses one, which is posted again next time.
 */
export async function postNew(
	events: readonly CustomerEvent[],
	posted: Set<string>,
	url: string,
	options: { readonly secret: string; readonly path?: string | undefined },
): Promise<void> {
	for (const { id, type, body } of events) {
		if (posted.has(id)) continue
		const event = { ...body, id, type }
		const payload = JSON.stringify({ api_version: '1.0', event })
		const answer = await postEvent(url, payload, options)
		if (!answer.ok) {
			throw new Error(
				`The webhook answered ${String(answer.status)} to ${type}.`,
			)
		}
		posted.add(id)
	}
}
