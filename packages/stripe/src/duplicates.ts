// A payer's second subscription, with `oneSubscription` (D-373 point 6): a
// sync finds it, and a job ends it at once and refunds it. Its events then
// sync the payer again.
import type { Job } from '@ultimabase/jobs'
import { defineJob } from '@ultimabase/jobs'
import type { StripeSubscription } from './billing-gateway.ts'
import { liveStatuses } from './billing-gateway.ts'
import { strings } from './job-input.ts'
import { stripeOf } from './running.ts'

/**
 * The live subscriptions beyond the first: the oldest stays. One still
 * `incomplete` is not paid, and Stripe expires it within a day. Stripe
 * lists them newest first, and the stable sort keeps that order for two
 * begun the same second, as on a frozen test clock (#385).
 */
export const duplicatesOf = (
	subscriptions: readonly StripeSubscription[],
): readonly StripeSubscription[] =>
	subscriptions
		.toReversed()
		.filter(({ status }) => liveStatuses.includes(status))
		.toSorted(
			(one, other) => one.startedAt.getTime() - other.startedAt.getTime(),
		)
		.slice(1)

/** Ends a second subscription at once and refunds it: the payer paid twice. */
export const duplicateJob: Job<
	'stripe.duplicate',
	{ readonly subscription: string }
> = defineJob({
	name: 'stripe.duplicate',
	input: strings('subscription'),
	// Each sync until it ends finds it again: one run at a time.
	key: ({ subscription }) => subscription,
	run: async ({ input, logger }) => {
		const { canceled, refunded } = await stripeOf(
			'stripe.duplicate',
		).gateway.cancelAndRefund(input.subscription)
		// A sync that read it live before its cancellation landed enqueues
		// it again, and that run finds nothing left to do (#386).
		if (!canceled && refunded.length === 0) {
			logger.info(
				input,
				'A payer’s second subscription was already canceled and refunded.',
			)
			return
		}
		logger.error(
			{ ...input, refunded },
			'A payer’s second subscription was canceled and refunded.',
		)
	},
})
