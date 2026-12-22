// What the game gives and takes: server code, in the caller's transaction
// when there is one.
import { credits } from '@ultimabase/credits'
import { gems } from './models.ts'

//#region grant
/** Ten gems a day, with no payment. */
export async function dailyReward(player: { readonly id: string }) {
	await credits.grant(player, gems(10), { reason: 'daily' })
}
//#endregion

//#region spend
/** A boost costs 25 gems; without them, `NOT_ENOUGH_CREDITS`. */
export async function buyBoost(player: { readonly id: string }) {
	await credits.spend(player, gems(25), { reason: 'boost' })
}
//#endregion
