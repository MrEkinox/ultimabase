/** Appends `items`, however many: a call spreads about 120,000 at most. */
export function append<Item>(into: Item[], items: readonly Item[]): void {
	for (const item of items) into.push(item)
}
