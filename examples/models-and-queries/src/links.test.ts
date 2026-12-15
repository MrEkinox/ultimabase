// A unique index whose missing values are equal, from server code.
import { testApplication } from '@ultimabase/testing'
import { asMaster } from 'ultimabase'
import { expect, it } from 'vitest'
import { app } from './app.ts'
import { Link } from './links.ts'

testApplication(app)

it('refuses a second link without a campaign', async () => {
	//#region equal-nulls-refused
	const home = { page: 'home', source: 'newsletter' }
	await Link.create({ data: home }, asMaster)
	await expect(Link.create({ data: home }, asMaster)).rejects.toMatchObject({
		code: 'UNIQUE_VIOLATION',
		details: { model: 'Link', fields: ['page', 'source', 'campaign'] },
	})
	// Another campaign is another link.
	await Link.create({ data: { ...home, campaign: 'winter' } }, asMaster)
	//#endregion
})
