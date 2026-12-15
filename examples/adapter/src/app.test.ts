// The application on its declared database, timed(memory()): its round
// trips, and what a developer sees when the adapter refuses a write.
import { testApplication } from '@ultimabase/testing'
import { asMaster } from 'ultimabase'
import { expect, it } from 'vitest'
import { app, database } from './app.ts'
import { Author, Post } from './models.ts'

//#region test-application
// memory() starts empty, so each test starts on an empty database.
testApplication(app, { database: 'declared' })
//#endregion
const missing = '00000000-0000-4000-8000-000000000000'

it('makes one round trip per query', async () => {
	//#region round-trips
	const before = database.roundTrips()
	const ada = await Author.create({ data: { name: 'Ada' } }, asMaster)
	await Post.create(
		{ data: { slug: 'hello', author: { connect: { id: ada.id } } } },
		asMaster,
	)
	await Author.findMany(
		{ include: { posts: { include: { author: true } } } },
		asMaster,
	)
	expect(database.roundTrips() - before).toBe(3)
	//#endregion
})

it('reports a unique index refusal', async () => {
	//#region unique
	const ada = await Author.create({ data: { name: 'Ada' } }, asMaster)
	const data = { slug: 'hello', author: { connect: { id: ada.id } } }
	await Post.create({ data }, asMaster)
	await expect(Post.create({ data }, asMaster)).rejects.toMatchObject({
		code: 'UNIQUE_VIOLATION',
		message: 'Unique constraint failed on Post (slug).',
		details: { model: 'Post', fields: ['slug'] },
	})
	//#endregion
})

it('reports a failed check', async () => {
	//#region check
	const connect = { id: missing }
	await expect(
		Post.create({ data: { slug: 'hello', author: { connect } } }, asMaster),
	).rejects.toMatchObject({
		code: 'NOT_FOUND',
		message: 'A connected Author does not exist.',
	})
	expect(await Post.count({}, asMaster)).toBe(0)
	//#endregion
})

it('reports a result out of range', async () => {
	const ada = await Author.create({ data: { name: 'Ada' } }, asMaster)
	await Post.create(
		{
			data: {
				slug: 'hello',
				views: 2_147_483_647,
				author: { connect: { id: ada.id } },
			},
		},
		asMaster,
	)
	//#region out-of-range
	// `hello` holds 2_147_483_647 views, the largest integer.
	const refused = Post.update(
		{ where: { slug: 'hello' }, data: { views: { increment: 1 } } },
		asMaster,
	)
	await expect(refused).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
	//#endregion
	//#region out-of-range-issues
	await expect(refused).rejects.toMatchObject({
		details: {
			issues: [
				{
					path: ['views'],
					message:
						'Expected a whole number from -2,147,483,648 to 2,147,483,647.',
				},
			],
		},
	})
	//#endregion
})
