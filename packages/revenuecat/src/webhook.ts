// The webhook (D-457 point 4, D-465 point 7): verified on the raw body,
// stored once with its job in one transaction, then answered 200. The event
// only says whom to read: its job reads RevenueCat back.
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Routes } from '@ultimabase/http'
import { routes } from '@ultimabase/http'
import { PublicError, transaction } from 'ultimabase'
import { z } from 'zod'
import { eventJob } from './jobs.ts'
import { M, RevenueCatEvent } from './models.ts'
import { runningOf } from './running.ts'

/** How old a signature may be, in seconds. */
const tolerance = 300

const ids = z.array(z.string()).nullish()
/** What the plugin reads of a webhook's body. */
const delivery = z.object({
	event: z.object({
		id: z.string().min(1),
		type: z.string(),
		app_user_id: z.string().nullish(),
		original_app_user_id: z.string().nullish(),
		aliases: ids,
		transferred_from: ids,
		transferred_to: ids,
		redeemed_from: ids,
		redeemed_by: ids,
	}),
})

/** Whether `header` signs `payload` with `secret`, within the tolerance. */
export function signed(
	payload: string,
	header: string,
	secret: string,
	now: number = Date.now(),
): boolean {
	const parts = new Map(
		header.split(',').map((part) => {
			const at = part.indexOf('=')
			return [part.slice(0, at).trim(), part.slice(at + 1).trim()] as const
		}),
	)
	const time = Number(parts.get('t'))
	const given = parts.get('v1') ?? ''
	if (!Number.isSafeInteger(time) || !/^[\da-f]{64}$/u.test(given)) {
		return false
	}
	if (Math.abs(now / 1000 - time) > tolerance) return false
	const expected = createHmac('sha256', secret)
		.update(`${time}.${payload}`)
		.digest()
	return timingSafeEqual(expected, Buffer.from(given, 'hex'))
}

/** The App User IDs an event names, anonymous ones left out. */
function customersOf(event: z.infer<typeof delivery>['event']): string[] {
	const named = [
		event.app_user_id,
		event.original_app_user_id,
		...(event.aliases ?? []),
		...(event.transferred_from ?? []),
		...(event.transferred_to ?? []),
		...(event.redeemed_from ?? []),
		...(event.redeemed_by ?? []),
	]
	const known = named.filter(
		(id): id is string =>
			typeof id === 'string' && id !== '' && !id.startsWith('$RCAnonymousID:'),
	)
	return [...new Set(known)]
}

/** Stores the event and enqueues its job; one received twice is stored once. */
async function store(event: z.infer<typeof delivery>['event']): Promise<void> {
	const data = {
		revenueCatId: event.id,
		type: event.type,
		customers: JSON.stringify(customersOf(event)),
	}
	try {
		await transaction(async () => {
			const { id } = await RevenueCatEvent.create({ data }, M)
			await eventJob.enqueue({ event: id })
		})
	} catch (error) {
		if (error instanceof PublicError && error.code === 'UNIQUE_VIOLATION') {
			return
		}
		throw error
	}
}

/** The body, or `undefined` when it is not an event. */
function parsed(payload: string): z.infer<typeof delivery> | undefined {
	try {
		const read = delivery.safeParse(JSON.parse(payload))
		return read.success ? read.data : undefined
	} catch {
		return undefined
	}
}

/** The webhook's route, at `path`. */
export const webhookRoutes = (path: string): Routes =>
	routes().post(path, async (c) => {
		const { revenueCat } = runningOf('The RevenueCat webhook')
		if (revenueCat === undefined) {
			const message = 'Payments are unavailable.'
			return c.json({ code: 'PAYMENT_UNAVAILABLE', message }, 503)
		}
		const header = c.req.header('x-revenuecat-webhook-signature')
		// The raw body: the signature covers its exact bytes.
		const payload = await c.req.text()
		if (header === undefined || !signed(payload, header, revenueCat.webhook)) {
			const message = 'The RevenueCat signature does not match.'
			return c.json({ code: 'UNAUTHENTICATED', message }, 401)
		}
		const body = parsed(payload)
		if (body === undefined) {
			const message = 'The body is not a RevenueCat event.'
			return c.json({ code: 'VALIDATION_FAILED', message }, 400)
		}
		await store(body.event)
		return c.json({ received: true })
	})
