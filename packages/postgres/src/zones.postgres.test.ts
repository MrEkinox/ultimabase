// A time zone `Intl` names by an old name groups by its current one, and one
// the database does not know is a refused query (D-452).
import { testApplication } from '@ultimabase/testing'
import { defineApp, defineModel, master } from 'ultimabase'
import { describe, expect, it } from 'vitest'
import { createAdapter } from './adapter.ts'
import { urls } from './test/servers.ts'

const M = { as: master }

const Tick = defineModel({
	name: 'Tick',
	fields: (f) => ({ at: f.dateTime() }),
})

describe.each(urls)('a time zone on %s', (url) => {
	testApplication(
		defineApp({ database: createAdapter({ url }), models: [Tick] }),
		{ database: 'declared' },
	)

	it('groups by each zone Intl names, as Node and browsers spell it', async () => {
		await Tick.create({ data: { at: new Date('2026-12-14T20:00:00Z') } }, M)
		const failed: string[] = []
		for (const timeZone of Intl.supportedValuesOf('timeZone')) {
			await Tick.groupBy(
				{ by: ['at'], truncate: { at: 'day' }, timeZone, _count: true },
				M,
			).catch(() => failed.push(timeZone))
		}
		expect(failed).toStrictEqual([])
		const [india] = await Tick.groupBy(
			{
				by: ['at'],
				truncate: { at: 'day' },
				timeZone: 'asia/calcutta',
				_count: true,
			},
			M,
		)
		expect(india?.at).toStrictEqual(new Date('2026-12-14T18:30:00Z'))
	})

	it('refuses a zone the database does not know', async () => {
		await Tick.create({ data: { at: new Date() } }, M)
		const read = Tick.groupBy(
			{ by: ['at'], truncate: { at: 'day' }, timeZone: 'US/Eastern' },
			M,
		)
		await expect(read).rejects.toMatchObject({
			code: 'INVALID_QUERY',
			message:
				'The database does not know the time zone US/Eastern: use its current IANA name.',
		})
	})
})
