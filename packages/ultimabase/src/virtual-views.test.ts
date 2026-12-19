// A virtual's `needs` names a count, an exists or an aggregate view (D-456):
// the read computing it reads the view as the caller, in its own query, and
// leaves it out of the row unless asked; a read rule on the view hides it.
import { asUser } from '@ultimabase/testing'
import { z } from 'zod'
import { afterEach, beforeEach, expect, expectTypeOf, it } from 'vitest'
import {
	allow,
	defineApp,
	defineModel,
	definePlugin,
	master,
	memory,
} from './index.ts'
import { recording } from './internal.ts'

const users = definePlugin({ name: 'users', userModel: true })

const Account = defineModel({
	name: 'Account',
	use: [users.use()],
	fields: (f) => ({ name: f.string() }),
}).with({ access: allow.public })

const staff = {
	read: ({ caller }: { caller: { kind: string } }) => caller.kind === 'master',
}

const seen: unknown[] = []

const Ticket = defineModel({
	name: 'Ticket',
	fields: (f) => ({
		title: f.string(),
		follows: f.many(() => Follow, { inverse: 'ticket' }),
		followers: f.count(() => Follow, { from: 'follows' }),
		urgent: f.exists(() => Follow, { from: 'follows' }),
		topScore: f.max(() => Follow, { from: 'follows', field: 'score' }),
		staffCount: f
			.count(() => Follow, { from: 'follows' })
			.with({ access: staff }),
		summary: f.virtual(z.string(), {
			needs: ['title', 'followers', 'urgent', 'topScore'],
		}),
		secret: f.virtual(z.number(), { needs: ['staffCount'] }),
	}),
}).with({
	access: allow.public,
	relations: { urgent: { where: ({ where }) => where({ urgent: true }) } },
	virtuals: {
		summary: {
			run: ({ record }) => {
				expectTypeOf(record.followers).toEqualTypeOf<number>()
				expectTypeOf(record.urgent).toEqualTypeOf<boolean>()
				expectTypeOf(record.topScore).toEqualTypeOf<number | null>()
				seen.push(record)
				const { title, followers, urgent, topScore } = record
				return `${title}:${followers}:${urgent}:${topScore}`
			},
		},
		secret: { run: ({ record }) => record.staffCount },
	},
})

const Follow = defineModel({
	name: 'Follow',
	fields: (f) => ({
		score: f.number(),
		urgent: f.boolean({ default: false }),
		hidden: f.boolean({ default: false }),
		ticket: f.one(() => Ticket),
	}),
}).with({ access: { read: ({ where }) => where({ hidden: false }) } })

const M = { as: master }
let app: ReturnType<typeof defineApp>
let ada: { readonly id: string }

beforeEach(async () => {
	app = defineApp({
		database: memory(),
		models: [Account, Ticket, Follow],
		plugins: [users.plugin()],
	})
	await app.start()
	ada = await Account.create({ data: { name: 'Ada' } }, M)
	const ticket = await Ticket.create({ data: { title: 'T' } }, M)
	await Follow.createMany(
		{
			data: [
				{ score: 2, ticket: { connect: { id: ticket.id } } },
				{
					score: 5,
					urgent: true,
					hidden: true,
					ticket: { connect: { id: ticket.id } },
				},
				{ score: 3, ticket: { connect: { id: ticket.id } } },
			],
		},
		M,
	)
	await Ticket.create({ data: { title: 'E' } }, M)
	seen.length = 0
})
afterEach(async () => app.stop())

const byTitle = { orderBy: { title: 'desc' } } as const

it('reads each view as the caller, out of the row', async () => {
	const rows = await Ticket.findMany(byTitle, { as: asUser(ada) })
	const keys = ['createdAt', 'id', 'summary', 'title', 'updatedAt']
	expect(rows.map((row) => Object.keys(row).toSorted())).toStrictEqual([
		keys,
		keys,
	])
	expect(rows.map(({ summary }) => summary)).toStrictEqual([
		'T:2:false:3',
		'E:0:false:null',
	])
	expect(seen).toStrictEqual([
		{
			id: rows[0]?.id,
			title: 'T',
			followers: 2,
			urgent: false,
			topScore: 3,
		},
		{
			id: rows[1]?.id,
			title: 'E',
			followers: 0,
			urgent: false,
			topScore: null,
		},
	])
	// Master reads the hidden follow, so its views count it.
	const { result: all, reads } = await recording(async () =>
		Ticket.findMany({ ...byTitle, select: { summary: true } }, M),
	)
	expect(all).toStrictEqual([
		{ summary: 'T:3:true:5' },
		{ summary: 'E:0:false:null' },
	])
	// The row's own fields are the columns its needs store; no view's name.
	const own = reads.find(({ relation }) => relation === undefined)
	expect(own?.fields).toStrictEqual(['id', 'title'])
	// A view the query asks for is in the row, as the virtual reads it.
	expect(
		await Ticket.findFirst(
			{ ...byTitle, select: { followers: true, summary: true } },
			{ as: asUser(ada) },
		),
	).toStrictEqual({ followers: 2, summary: 'T:2:false:3' })
	// A write's row computes it too.
	const made = await Ticket.create({ data: { title: 'N' } }, M)
	expect(made.summary).toBe('N:0:false:null')
})

it("hides the virtual from a caller its view's read rule refuses", async () => {
	const where = { where: { title: 'T' } }
	const row = await Ticket.findFirstOrThrow(where, { as: asUser(ada) })
	expect(Object.keys(row)).not.toContain('secret')
	expect(
		await Ticket.findFirstOrThrow({ ...where, select: { secret: true } }, M),
	).toStrictEqual({ secret: 3 })
})

it('stops startup on a one view', async () => {
	const Shelf = defineModel({
		name: 'Shelf',
		fields: (f) => ({
			books: f.many(() => Book, { inverse: 'shelf' }),
			first: f.one(() => Book, { from: 'books' }),
			// @ts-expect-error -- a one view is no value of the row
			opener: f.virtual(z.string(), { needs: ['first'] }),
		}),
	}).with({
		virtuals: { opener: { run: () => '' } },
	})
	const Book = defineModel({
		name: 'Book',
		fields: (f) => ({ shelf: f.one(() => Shelf) }),
	})
	const started = defineApp({ database: memory(), models: [Shelf, Book] })
	await expect(started.start()).rejects.toThrow(
		'Shelf.opener needs first, neither a scalar field, a one relation the row stores, nor a count, exists or aggregate view.',
	)
})
