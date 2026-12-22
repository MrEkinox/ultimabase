import { expect, it } from 'vitest'
import { asUser } from '@ultimabase/testing'
import { allow, defineApp, defineModel, memory } from './index.ts'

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
	const as = asUser({ id: '00000000-0000-4000-8000-000000000000' })
	const create = Array.from({ length: 130_000 }, (_, size) => ({ size }))
	await Shop.create({ data: { name: 'a', items: { create } } }, { as })
	expect(await Item.count({}, { as })).toBe(create.length)
	await app.stop()
}, 30_000)
