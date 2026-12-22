//#region script
// `yarn deploy`: from the deploy pipeline, before the application. It
// changes nothing, and fails when RevenueCat sells a product the catalog
// does not name: a payer would buy it and get nothing.
import { checkRevenueCatCatalog } from '@ultimabase/revenuecat'
import { products, projectId } from './revenuecat.ts'

const secret = process.env['REVENUECAT_SECRET_KEY']
if (secret === undefined) throw new Error('Set REVENUECAT_SECRET_KEY.')
await checkRevenueCatCatalog({ projectId, secret, products })
//#endregion
