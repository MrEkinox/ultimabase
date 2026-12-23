---
'@ultimabase/revenuecat': patch
---

`revenueCat.portal` gives the page of a subscription in billing retry when the payer has no live one (D-500), where the payer changes the card. It threw `NOT_SUBSCRIBED`.
