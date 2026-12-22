// What the application sells with: the RevenueCat project and the catalog,
// shared by the plugin, the deploy script and the tests.
//#region selling
import { gems500, lifetime, pro } from './catalog.ts'

// The project's id, `proj…`, in the dashboard's address: not a secret.
export const projectId = 'proj1a2b3c4d'

export const products = [pro, gems500, lifetime]
//#endregion
