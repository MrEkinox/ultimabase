// What the application sells: a subscription, gems paid once and a lifetime
// access. The stores and RevenueCat hold the prices; the code names each
// store product id the application sells.
//#region catalog
import { defineCredit, defineProduct } from '@ultimabase/revenuecat'

export const gems = defineCredit({ key: 'gems' })

export const pro = defineProduct({
	key: 'pro',
	prices: {
		// The month's price changed: new payers buy `pro_month_v2`, and those
		// who subscribed before keep `pro_month`. Each paid month gives its
		// gems; a trial gives none.
		monthly: { ids: ['pro_month', 'pro_month_v2'], gives: [gems(100)] },
		yearly: { ids: ['pro_year'] },
	},
})
//#endregion

//#region once
// A pack of gems, bought again and again.
export const gems500 = defineProduct({
	key: 'gems500',
	ids: ['gems_500'],
	gives: [gems(500)],
})

// Paid once, kept for good: its access is an entitlement in RevenueCat.
export const lifetime = defineProduct({ key: 'lifetime', ids: ['lifetime'] })
//#endregion
