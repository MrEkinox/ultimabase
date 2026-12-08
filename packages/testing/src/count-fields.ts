// A count field in the contract (D-438): how many rows its view keeps, or
// how many different keys of its `distinct`, as the caller reads them; read,
// filtered and sorted, at the root and through a relation.
import type { Adapter, Identity } from 'ultimabase'
import { allow, defineModel, master } from 'ultimabase'
import { beforeEach, describe, expect, it } from 'vitest'
import { started } from './suite.ts'

const M: { readonly as: Identity } = { as: master }
const anonymous: Identity = { kind: 'anonymous' }

const Agent = defineModel({
	name: 'Agent',
	fields: (f) => ({ name: f.string(), listed: f.boolean() }),
}).with({ access: { read: ({ where }) => where({ listed: true }) } })

const Desk = defineModel({
	name: 'Desk',
	fields: (f) => ({
		name: f.string({ unique: true }),
		tickets: f.many(() => Ticket, { inverse: 'desk' }),
		openCount: f.count(() => Ticket, { from: 'tickets' }),
		agentCount: f.count(() => Ticket, {
			from: 'tickets',
			distinct: ['agent'],
		}),
		topicCount: f.count(() => Ticket, {
			from: 'tickets',
			distinct: ['topic'],
		}),
	}),
}).with({
	access: allow.public,
	relations: {
		openCount: { where: ({ where }) => where({ open: true }) },
		agentCount: { where: ({ where }) => where({}) },
		topicCount: { where: ({ where }) => where({}) },
	},
})

const Ticket = defineModel({
	name: 'Ticket',
	fields: (f) => ({
		open: f.boolean({ default: false }),
		hidden: f.boolean({ default: false }),
		topic: f.string(),
		desk: f.one(() => Desk),
		agent: f.one(() => Agent, { optional: true }),
	}),
}).with({ access: { read: ({ where }) => where({ hidden: false }) } })

const agent = async (name: string, listed: boolean) => ({
	connect: { id: (await Agent.create({ data: { name, listed } }, M)).id },
})

const read = async (as: Identity) =>
	Desk.findMany(
		{
			orderBy: { name: 'asc' },
			select: {
				name: true,
				openCount: true,
				agentCount: true,
				topicCount: true,
			},
		},
		{ as },
	)

export function countFields(create: () => Adapter): void {
	describe('count fields', () => {
		started(create, [Agent, Desk, Ticket])

		beforeEach(async () => {
			const kim = await agent('Kim', true)
			// Lee is hidden from everyone but Master: a `null` key, as no agent is.
			const lee = await agent('Lee', false)
			const tickets = {
				Ada: [
					{ open: true, topic: 'a', agent: kim },
					{ open: true, topic: 'a', agent: lee },
					{ open: true, topic: 'b' },
					{ topic: 'a', agent: kim },
					{ open: true, hidden: true, topic: 'c', agent: kim },
				],
				Bob: [{ topic: 'a' }],
				Cy: [],
				Dee: [
					{ open: true, hidden: true, topic: 'd' },
					{ open: true, hidden: true, topic: 'd' },
				],
			}
			for (const [name, list] of Object.entries(tickets)) {
				await Desk.create({ data: { name, tickets: { create: list } } }, M)
			}
		})

		const names = async (args: object, as: Identity = master) =>
			(await Desk.findMany({ orderBy: { name: 'asc' }, ...args }, { as })).map(
				(row) => row.name,
			)

		it('reads the rows and the keys the caller reads', async () => {
			expect(await read(master)).toEqual([
				{ name: 'Ada', openCount: 4, agentCount: 3, topicCount: 3 },
				{ name: 'Bob', openCount: 0, agentCount: 1, topicCount: 1 },
				{ name: 'Cy', openCount: 0, agentCount: 0, topicCount: 0 },
				{ name: 'Dee', openCount: 2, agentCount: 1, topicCount: 1 },
			])
			// The hidden tickets drop out; Lee is a `null` key, as no agent is.
			expect(await read(anonymous)).toEqual([
				{ name: 'Ada', openCount: 3, agentCount: 2, topicCount: 2 },
				{ name: 'Bob', openCount: 0, agentCount: 1, topicCount: 1 },
				{ name: 'Cy', openCount: 0, agentCount: 0, topicCount: 0 },
				{ name: 'Dee', openCount: 0, agentCount: 0, topicCount: 0 },
			])
		})

		it('filters on the number', async () => {
			expect(await names({ where: { openCount: 0 } })).toEqual(['Bob', 'Cy'])
			const where = { agentCount: { gt: 0, lt: 3 } }
			expect(await names({ where })).toEqual(['Bob', 'Dee'])
			expect(await names({ where }, anonymous)).toEqual(['Ada', 'Bob'])
			const some = { openCount: { in: [2, 3] }, NOT: { topicCount: 1 } }
			expect(await names({ where: some }, anonymous)).toEqual(['Ada'])
		})

		it('sorts by the number', async () => {
			const orderBy = [{ openCount: 'desc' }, { name: 'asc' }] as const
			expect(await names({ orderBy })).toEqual(['Ada', 'Dee', 'Bob', 'Cy'])
			expect(await names({ orderBy }, anonymous)).toEqual([
				'Ada',
				'Bob',
				'Cy',
				'Dee',
			])
			const keys = [{ agentCount: 'asc' }, { name: 'desc' }] as const
			expect(await names({ orderBy: keys })).toEqual([
				'Cy',
				'Dee',
				'Bob',
				'Ada',
			])
		})

		it('pages exactly from a cursor through a count sort', async () => {
			const orderBy = [{ openCount: 'desc' }, { name: 'asc' }] as const
			const rows = await Desk.findMany({ orderBy }, M)
			const all = rows.map((row) => row.name)
			for (const [at, row] of rows.entries()) {
				const cursor = { id: row.id }
				const after = await names({ orderBy, cursor, take: 2 })
				expect(after).toEqual(all.slice(at, at + 2))
			}
		})

		it('reads, filters and sorts through a relation', async () => {
			const tickets = await Ticket.findMany(
				{
					where: { desk: { is: { openCount: { gte: 1 } } } },
					orderBy: [{ desk: { agentCount: 'asc' } }, { topic: 'asc' }],
					select: { topic: true, desk: { select: { openCount: true } } },
				},
				{ as: anonymous },
			)
			expect(tickets).toEqual([
				{ topic: 'a', desk: { openCount: 3 } },
				{ topic: 'a', desk: { openCount: 3 } },
				{ topic: 'a', desk: { openCount: 3 } },
				{ topic: 'b', desk: { openCount: 3 } },
			])
			const desks = await Desk.findMany(
				{ where: { tickets: { some: { desk: { is: { agentCount: 1 } } } } } },
				M,
			)
			expect(desks.map((row) => row.name).toSorted()).toEqual(['Bob', 'Dee'])
		})
	})
}
