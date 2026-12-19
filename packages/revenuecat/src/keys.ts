// The checks every catalog definition shares, as `@ultimabase/credits`
// gives them, and RevenueCat's API keys.
import { Refused } from 'ultimabase'

export { checkKey, ownKeys, whereOf } from '@ultimabase/credits/internal'

/** Refuses what is not a RevenueCat v2 secret key, `sk_…`. */
export function checkSecret(
	where: string,
	secret: unknown,
): asserts secret is string {
	if (typeof secret !== 'string' || !secret.startsWith('sk_')) {
		throw new Refused(`${where} is a RevenueCat v2 secret key, sk_….`)
	}
}
