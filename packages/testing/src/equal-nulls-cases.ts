// Unique indexes whose missing values are equal in the contract (D-450): two
// rows with the same values, missing ones included, are in conflict.
import type { Adapter } from 'ultimabase'
import { defineModel, master } from 'ultimabase'
import { describe, expect, it } from 'vitest'
import { started } from './suite.ts'

const M = { as: master }

const Link = defineModel({
	name: 'Link',
	fields: (f) => ({
		page: f.string(),
		source: f.string(),
		medium: f.string({ optional: true }),
		campaign: f.string({ optional: true }),
	}),
	indexes: [
		{
			fields: ['page', 'source', 'medium', 'campaign'],
			unique: true,
			nulls: 'equal',
		},
	],
})

// The missing value first, a case-insensitive code, the live rows only.
const Code = defineModel({
	name: 'Code',
	fields: (f) => ({
		scope: f.string({ optional: true }),
		code: f.string(),
		live: f.boolean(),
	}),
	indexes: [
		{
			fields: ['scope', 'code'],
			unique: true,
			mode: 'insensitive',
			where: { live: true },
			nulls: 'equal',
		},
	],
})

const fields = ['page', 'source', 'medium', 'campaign']
const twice = { code: 'UNIQUE_VIOLATION', details: { model: 'Link', fields } }
const home = { page: 'home', source: 'news' }

export function equalNullsCases(create: () => Adapter): void {
	describe('unique indexes whose missing values are equal', () => {
		started(create, [Link, Code])

		it('refuses a row whose values, missing ones included, another has', async () => {
			await Link.create({ data: home }, M)
			await expect(Link.create({ data: home }, M)).rejects.toMatchObject(twice)
			const mail = { ...home, medium: 'mail' }
			await Link.create({ data: mail }, M)
			await expect(Link.create({ data: mail }, M)).rejects.toMatchObject(twice)
			await Link.create({ data: { ...home, campaign: 'winter' } }, M)
			await Link.create({ data: { ...mail, campaign: 'winter' } }, M)
			expect(await Link.count({}, M)).toBe(4)
		})

		it('refuses an update or a createMany that repeats missing values', async () => {
			await Link.create({ data: home }, M)
			const mail = await Link.create({ data: { ...home, medium: 'mail' } }, M)
			await expect(
				Link.update({ where: { id: mail.id }, data: { medium: null } }, M),
			).rejects.toMatchObject(twice)
			const other = { page: 'blog', source: 'ads' }
			await expect(
				Link.createMany({ data: [other, other] }, M),
			).rejects.toMatchObject(twice)
			expect(await Link.count({}, M)).toBe(2)
		})

		it('compares a missing first value, ignores case, keeps the where', async () => {
			await Code.create({ data: { code: 'ABC', live: true } }, M)
			await expect(
				Code.create({ data: { code: 'abc', live: true } }, M),
			).rejects.toMatchObject({
				code: 'UNIQUE_VIOLATION',
				details: { model: 'Code', fields: ['scope', 'code'] },
			})
			await Code.create({ data: { code: 'abc', live: false } }, M)
			await Code.create({ data: { scope: 'eu', code: 'abc', live: true } }, M)
			expect(await Code.count({}, M)).toBe(3)
		})
	})
}
