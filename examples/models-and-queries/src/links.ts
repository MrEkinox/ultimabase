// A tracked link: one per page, source and campaign, the campaign optional.
import { defineModel } from 'ultimabase'

//#region equal-nulls
export const Link = defineModel({
	name: 'Link',
	fields: (f) => ({
		page: f.string(),
		source: f.string(),
		campaign: f.string({ optional: true }),
	}),
	indexes: [
		// Without `nulls: 'equal'`, two links without a campaign would not
		// clash.
		{ fields: ['page', 'source', 'campaign'], unique: true, nulls: 'equal' },
	],
})
//#endregion
