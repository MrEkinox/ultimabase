// A rule's `where` refuses a key set to `undefined`, which a query's `where`
// reads as no condition (D-84): in a rule it is a value not loaded yet, such
// as a binding an import cycle leaves empty, and it would open every row
// (D-413).
import { asUser, testApplication } from '@ultimabase/testing'
import { describe, expect, it } from 'vitest'
import { defineApp, defineModel, master, memory, PublicError } from './index.ts'

const M = { as: master }
const ada = { as: asUser({ id: 'ada' }) }

// A binding an import cycle leaves unloaded, in a shared filters module.
function shared(): { readonly name: string } | undefined {
	return undefined
}
const unloaded = shared()

const Team = defineModel({
	name: 'Team',
	fields: (f) => ({ name: f.string() }),
})

const Note = defineModel({
	name: 'Note',
	fields: (f) => ({ text: f.string(), team: f.one(() => Team) }),
}).with({
	access: { read: ({ where }) => where({ team: { is: unloaded } }) },
})

// Read by all, so the write rule's own where is the one judged.
const Card = defineModel({
	name: 'Card',
	fields: (f) => ({ text: f.string(), team: f.one(() => Team) }),
}).with({
	access: {
		read: () => true,
		update: ({ where }) =>
			where(
				{ team: { is: unloaded } },
				new PublicError('ACCESS_DENIED', 'Not your team.'),
			),
	},
})

const Draft = defineModel({
	name: 'Draft',
	fields: (f) => ({ text: f.string() }),
}).with({
	hooks: {
		beforeFind: ({ where }) => where({ OR: [{ text: unloaded?.name }] }),
	},
})

const refusal = (path: string) =>
	`A rule's where holds undefined at ${path}. Leave a condition out rather than set it to undefined.`

describe("a rule's where", () => {
	testApplication(
		defineApp({ database: memory(), models: [Team, Note, Card, Draft] }),
	)

	it('refuses undefined rather than match every row', async () => {
		const team = await Team.create({ data: { name: 'theirs' } }, M)
		const data = { text: 'secret', team: { connect: { id: team.id } } }
		await Note.create({ data }, M)
		const card = await Card.create({ data }, M)
		await expect(Note.findMany({}, ada)).rejects.toThrow(refusal('team.is'))
		await expect(
			Card.update({ where: { id: card.id }, data: { text: 'mine' } }, ada),
		).rejects.toThrow(refusal('team.is'))
		await expect(Draft.findMany({}, M)).rejects.toThrow(refusal('OR.0.text'))
		expect(await Card.findMany({ select: { text: true } }, M)).toStrictEqual([
			{ text: 'secret' },
		])
	})
})
