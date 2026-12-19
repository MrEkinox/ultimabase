# @ultimabase/credits

Credits for UltimaBase, as gems or a quota: each owner's balance and each
move of credits are rows of the application, granted and spent by server
code, with or without a payment plugin.

```bash
npm i @ultimabase/credits
```

Gems a player earns each day:

<!-- examples/credits/src/rewards.ts#grant -->

```ts
/** Ten gems a day, with no payment. */
export async function dailyReward(player: { readonly id: string }) {
	await credits.grant(player, gems(10), { reason: 'daily' })
}
```

Documentation: [Credits](https://ultimabase.dev/docs/credits). The full example, with its tests: [`examples/credits`](https://github.com/MrEkinox/ultimabase/tree/main/examples/credits).
