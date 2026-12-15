// What memory() keeps, and what it shares with PostgreSQL.
import { testApplication } from '@ultimabase/testing'
import { asMaster } from 'ultimabase'
import { expect, it } from 'vitest'
import { app } from './app.ts'
import { Contact } from './models.ts'

testApplication(app)

it('changes nothing when a write fails', async () => {
	//#region whole
	const ada = { name: 'Ada', email: 'ada@example.com' }
	// The second has the first's email: the whole write is refused.
	const data = [ada, { ...ada, name: 'Ada L.' }]
	await expect(Contact.createMany({ data }, asMaster)).rejects.toMatchObject({
		code: 'UNIQUE_VIOLATION',
	})
	expect(await Contact.count({}, asMaster)).toBe(0)
	//#endregion
})

it('sorts strings by their bytes, as PostgreSQL\'s "C" collation does', async () => {
	//#region order
	const names = ['adam', 'Émile', 'Zoe', 'Ada']
	const data = names.map((name) => ({ name, email: `${name}@example.com` }))
	await Contact.createMany({ data }, asMaster)
	const sorted = await Contact.findMany({ orderBy: { name: 'asc' } }, asMaster)
	// Capitals first, then small letters, then letters with accents.
	expect(sorted.map((contact) => contact.name)).toEqual([
		'Ada',
		'Zoe',
		'adam',
		'Émile',
	])
	//#endregion
})

it("reads words as PostgreSQL's 'simple' search does", async () => {
	await Contact.createMany(
		{
			data: [
				{ name: 'Émile Zola', email: 'emile@example.com' },
				{ name: 'Jean-Paul Sartre', email: 'sartre@example.com' },
			],
		},
		asMaster,
	)
	//#region words
	// With the contacts 'Émile Zola' and 'Jean-Paul Sartre'.
	// Words ignore case, a hyphen separates them, an accent counts.
	const zola = await Contact.findMany({ where: { _search: 'ZOLA' } }, asMaster)
	expect(zola.map(({ name }) => name)).toEqual(['Émile Zola'])
	const paul = await Contact.findMany({ where: { _search: 'paul' } }, asMaster)
	expect(paul.map(({ name }) => name)).toEqual(['Jean-Paul Sartre'])
	const emile = await Contact.findMany(
		{ where: { _search: 'emile' } },
		asMaster,
	)
	expect(emile).toEqual([])
	//#endregion
})
