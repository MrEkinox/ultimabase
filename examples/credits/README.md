# Credits

Gems a player earns each day and spends on a boost, with no shop
(`creditsPlugin()`): each player's balance and each move of gems are rows
of the application.

- `src/models.ts`: the `gems` credit, the `Player`, `Balance` and
  `CreditHistory` models.
- `src/rewards.ts`: `dailyReward` grants gems, `buyBoost` spends them.
- `src/app.ts`: the application.
- `src/app.test.ts`: three days of gems, a boost, and a boost refused.

`yarn start` runs it; `yarn vitest examples/credits` runs its tests.
