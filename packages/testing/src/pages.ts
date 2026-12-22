// The pages of the contract inside an included relation, and those of a cursor
// whose row is gone or that the filter leaves out.
import type { Adapter, ArgsOf } from 'ultimabase'
import { defineModel, master } from 'ultimabase'
import { beforeEach, describe, expect, it } from 'vitest'
import { started } from './suite.ts'

const M = { as: master }

const Album = defineModel({
	name: 'Album',
	fields: (f) => ({
		name: f.string({ unique: true }),
		songs: f.many(() => Song, { inverse: 'album' }),
	}),
})

const Song = defineModel({
	name: 'Song',
	fields: (f) => ({
		title: f.string(),
		disc: f.number({ integer: true }),
		album: f.one(() => Album),
	}),
})

type Page = Pick<
	ArgsOf<typeof Song, 'findMany'>,
	'where' | 'cursor' | 'skip' | 'take'
>

const page = async (args: Page): Promise<string[]> =>
	(await Song.findMany({ orderBy: { title: 'asc' }, ...args }, M)).map(
		(song) => song.title,
	)

/** The album's songs, by disc, then by title from the last. */
const nested = async (args: Page): Promise<string[]> => {
	const { songs } = await Album.findUniqueOrThrow(
		{
			where: { name: 'Blue' },
			include: {
				songs: { orderBy: [{ disc: 'asc' }, { title: 'desc' }], ...args },
			},
		},
		M,
	)
	return songs.map((song) => song.title)
}

export function pages(create: () => Adapter): void {
	describe('pages', () => {
		started(create, [Album, Song])

		let cursor: { readonly id: string }
		beforeEach(async () => {
			const songs = [
				{ title: 'a', disc: 2 },
				{ title: 'b', disc: 1 },
				{ title: 'c', disc: 1 },
				{ title: 'd', disc: 2 },
			]
			// Another album's songs, which take no place in the page.
			await Album.create(
				{ data: { name: 'Red', songs: { create: [{ title: 'e', disc: 1 }] } } },
				M,
			)
			await Album.create(
				{ data: { name: 'Blue', songs: { create: songs } } },
				M,
			)
			const { id } = await Song.findFirstOrThrow({ where: { title: 'c' } }, M)
			cursor = { id }
		})

		it('reads nothing from a gone cursor', async () => {
			await Song.delete({ where: cursor }, M)
			expect(await page({ cursor })).toEqual([])
			expect(await page({ cursor, take: -2 })).toEqual([])
		})

		it('starts at the place of a cursor the filter leaves out', async () => {
			const where = { title: { not: 'c' } }
			expect(await page({ where, cursor })).toEqual(['d', 'e'])
		})

		it('skips and takes in an included relation, forwards and backwards', async () => {
			expect(await nested({})).toEqual(['c', 'b', 'd', 'a'])
			expect(await nested({ skip: 1, take: 2 })).toEqual(['b', 'd'])
			expect(await nested({ take: -2 })).toEqual(['d', 'a'])
			expect(await nested({ take: -2, skip: 1 })).toEqual(['b', 'd'])
			expect(await nested({ take: 0 })).toEqual([])
		})

		it('starts at a cursor in an included relation', async () => {
			expect(await nested({ cursor, skip: 1 })).toEqual(['b', 'd', 'a'])
			expect(await nested({ cursor, take: 2 })).toEqual(['c', 'b'])
			expect(await nested({ cursor, take: -2 })).toEqual(['c'])
		})
	})
}
