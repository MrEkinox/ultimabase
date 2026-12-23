import { expect, it } from 'vitest'
import { allow, defineApp, defineModel, master, memory } from './index.ts'

const Shop = defineModel({
	name: 'Shop',
	fields: (f) => ({
		name: f.string(),
		items: f.many(() => Item, { inverse: 'shop' }),
	}),
}).with({ access: allow.public })
const Item = defineModel({
	name: 'Item',
	fields: (f) => ({ size: f.number(), shop: f.one(() => Shop) }),
}).with({ access: allow.public })

it('creates more nested rows than a call takes arguments', async () => {
	const app = defineApp({ database: memory(), models: [Shop, Item] })
	await app.start()
	// Master alone nests more than 5,000 rows (D-494).
	const as = master
	const create = Array.from({ length: 130_000 }, (_, size) => ({ size }))
	await Shop.create({ data: { name: 'a', items: { create } } }, { as })
	expect(await Item.count({}, { as })).toBe(create.length)
	await app.stop()
}, 30_000)
