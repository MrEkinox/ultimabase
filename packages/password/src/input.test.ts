// The inputs' checks and JSON Schemas (D-113), each user field type a
// sign-up may take.
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { SchemaField } from 'ultimabase'
import type { Property } from './input.ts'
import {
	emailOf,
	fieldProperty,
	normalized,
	outputSchema,
	passwordOf,
} from './input.ts'
import { signInInput, signUpInput } from './function-inputs.ts'

/** The types' names as given: a user model's kind goes in front (D-411). */
const named = (base: string) => base

type Scalar = Extract<SchemaField, { kind: 'scalar' }>

const scalar = (
	name: string,
	type: Scalar['type'],
	extra: { optional?: boolean; values?: readonly string[]; list?: true } = {},
): Scalar => ({
	kind: 'scalar',
	name,
	type,
	list: extra.list ?? false,
	optional: extra.optional ?? false,
	unique: false,
	...(extra.values === undefined ? {} : { values: extra.values }),
})

const fields = new Map<string, Property>(
	[
		scalar('name', 'string'),
		scalar('age', 'number', { optional: true }),
		scalar('admin', 'boolean', { optional: true }),
		scalar('born', 'dateTime', { optional: true }),
		scalar('role', 'enum', { optional: true, values: ['reader', 'writer'] }),
		scalar('tags', 'string', { list: true }),
	].map((field) => [
		field.name,
		fieldProperty(field, !field.optional && !field.list, 'test'),
	]),
)
const signUp = signUpInput(named, fields)['~standard']
const base = {
	email: 'ada@example.com',
	password: 'correct horse',
	name: 'Ada',
}

describe('a sign-up input', () => {
	it('reads each field, and dates from a string or a Date', () => {
		const born = new Date('1815-12-10')
		const read = signUp.validate({
			input: {
				...base,
				age: 36,
				admin: false,
				born: born.toISOString(),
				role: 'writer',
				tags: ['ts'],
			},
		})
		expect(read).toStrictEqual({
			value: {
				input: {
					...base,
					age: 36,
					admin: false,
					born,
					role: 'writer',
					tags: ['ts'],
				},
			},
		})
		expect(signUp.validate({ input: { ...base, born } })).toStrictEqual({
			value: { input: { ...base, born } },
		})
	})

	it('takes null for an optional field, and nothing for a missing one', () => {
		const empty = { age: null, admin: null, born: null, role: null }
		expect(signUp.validate({ input: { ...base, ...empty } })).toStrictEqual({
			value: { input: { ...base, ...empty } },
		})
		expect(signUp.validate({ input: { ...base, name: null } })).toMatchObject({
			issues: [{ path: ['input', 'name'], message: 'Expected a string.' }],
		})
	})

	it('reports every issue with its path', () => {
		const read = signUp.validate({
			input: {
				email: 3,
				password: 'x',
				age: Number.NaN,
				admin: 'yes',
				born: 'never',
				role: 'owner',
				tags: ['ts', ''],
				extra: true,
			},
		})
		expect(read).toStrictEqual({
			issues: [
				{ path: ['input', 'extra'], message: 'Unknown field.' },
				{ path: ['input', 'email'], message: 'Expected a string.' },
				{
					path: ['input', 'password'],
					message: 'A password has 8 to 256 characters.',
					code: 'PASSWORD_LENGTH',
				},
				{ path: ['input', 'name'], message: 'Required.' },
				{ path: ['input', 'age'], message: 'Expected a finite number.' },
				{ path: ['input', 'admin'], message: 'Expected a boolean.' },
				{
					path: ['input', 'born'],
					message: 'Expected a Date of years 1 to 9999.',
				},
				{ path: ['input', 'role'], message: 'Expected one of reader, writer.' },
				{
					path: ['input', 'tags'],
					message:
						'Expected a list of non-empty strings without a NUL or a lone surrogate.',
				},
			],
		})
		expect(signUp.validate({ input: { ...base, tags: 'ts' } })).toMatchObject({
			issues: [
				{
					message:
						'Expected a list of non-empty strings without a NUL or a lone surrogate.',
				},
			],
		})
		expect(signUp.validate({ input: { ...base, born: 0 } })).toMatchObject({
			issues: [{ message: 'Expected a Date of years 1 to 9999.' }],
		})
		expect(signUp.validate({ input: { ...base, password: 3 } })).toMatchObject({
			issues: [{ message: 'Expected a string.' }],
		})
	})

	it('refuses what the kernel would refuse on the write (D-139)', () => {
		const read = signUp.validate({
			input: { ...base, name: 'A\u0000da', born: '+010000-01-01T00:00:00Z' },
		})
		expect(read).toStrictEqual({
			issues: [
				{
					path: ['input', 'name'],
					message: 'Expected a string without a NUL or a lone surrogate.',
				},
				{
					path: ['input', 'born'],
					message: 'Expected a Date of years 1 to 9999.',
				},
			],
		})
	})

	it('refuses a root or an input that is not an object', () => {
		expect(signUp.validate('x')).toMatchObject({
			issues: [
				{ path: ['input'], message: 'Expected an object.' },
				{ path: [], message: 'Expected an object.' },
			],
		})
		expect(signInInput(named)['~standard'].validate({ input: [] })).toStrictEqual({
			issues: [{ path: ['input'], message: 'Expected an object.' }],
		})
	})

	it('exports a JSON Schema whose input is the named object', () => {
		const json = signUp.jsonSchema.input()
		expect(json).toStrictEqual(signUp.jsonSchema.output())
		expect(json).toMatchObject({
			properties: { input: { $ref: '#/$defs/SignUp' } },
			required: ['input'],
			$defs: {
				SignUp: {
					required: ['email', 'password', 'name'],
					additionalProperties: false,
					properties: {
						email: { type: 'string', format: 'email' },
						name: { type: 'string' },
						age: { type: ['number', 'null'] },
						born: { type: ['string', 'null'], format: 'date-time' },
						role: {
							type: ['string', 'null'],
							enum: ['reader', 'writer', null],
						},
						tags: { type: 'array', items: { type: 'string', minLength: 1 } },
					},
				},
			},
		})
		const required = fieldProperty(
			scalar('role', 'enum', { values: ['a'] }),
			true,
			'test',
		)
		expect(required.json).toStrictEqual({ type: 'string', enum: ['a'] })
		const day = fieldProperty(scalar('on', 'date'), true, 'test')
		expect(day.json).toStrictEqual({ type: 'string', format: 'date' })
		expect(day.read('2026-02-29')).toStrictEqual({
			message: "Expected a day written '2026-07-31'.",
		})
	})
})

describe('an integer field', () => {
	const field = { ...scalar('count', 'number'), integer: true } as const
	const list = { ...field, list: true }

	it('takes whole numbers of 32 bits only, as the kernel does (D-132)', () => {
		const { read } = fieldProperty(field, true, 'test')
		expect(read(-2_147_483_648)).toStrictEqual({ value: -2_147_483_648 })
		const message =
			'Expected a whole number from -2,147,483,648 to 2,147,483,647.'
		expect(read(1.5)).toStrictEqual({ message })
		expect(read(2 ** 31)).toStrictEqual({ message })
		expect(fieldProperty(list, true, 'test').read([1, 2.5])).toStrictEqual({
			message:
				'Expected a list of whole numbers from -2,147,483,648 to 2,147,483,647.',
		})
	})

	it('is an integer in its JSON Schema, an Int over GraphQL', () => {
		const range = { minimum: -2_147_483_648, maximum: 2_147_483_647 }
		expect(fieldProperty(field, true, 'test').json).toStrictEqual({
			type: 'integer',
			...range,
		})
		expect(fieldProperty(list, true, 'test').json).toStrictEqual({
			type: 'array',
			items: { type: 'integer', ...range },
		})
	})
})

describe('a decimal field', () => {
	const field = { ...scalar('price', 'decimal'), precision: 5, scale: 2 }

	it('takes a decimal string its digits hold, as the kernel does (D-145)', () => {
		const { read } = fieldProperty(field, true, 'test')
		expect(read('012.5')).toStrictEqual({ value: '012.5' })
		const message =
			"Expected a decimal string of at most 5 digits, 2 after the point, such as '12.50'."
		for (const value of [12.5, '1e2', '1.234', '1000']) {
			expect(read(value)).toStrictEqual({ message })
		}
	})

	it('is a patterned string in its JSON Schema', () => {
		expect(fieldProperty(field, true, 'test').json).toStrictEqual({
			type: 'string',
			pattern: '^-?\\d+(\\.\\d+)?$',
		})
	})
})

describe('a json field', () => {
	const Address = z.object({ city: z.string() }).meta({ id: 'Address' })
	const prefs = z.object({ theme: z.enum(['light']), shipTo: Address })

	it('carries its schema, null too when optional, its $defs lifted', () => {
		const typed = signUpInput(
			named,
			new Map([
				['prefs', fieldProperty(scalar('prefs', 'json'), true, 'test', prefs)],
				[
					'bio',
					fieldProperty(
						scalar('bio', 'json', { optional: true }),
						false,
						'test',
						z.string(),
					),
				],
			]),
		)['~standard']
		expect(typed.jsonSchema.input()).toMatchObject({
			$defs: {
				Address: { type: 'object', required: ['city'] },
				SignUp: {
					properties: {
						prefs: {
							type: 'object',
							properties: { shipTo: { $ref: '#/$defs/Address' } },
						},
						bio: { anyOf: [{ type: 'string' }, { type: 'null' }] },
					},
				},
			},
		})
		const value = { theme: 'unchecked here' }
		expect(
			typed.validate({
				input: {
					email: 'ada@example.com',
					password: 'correct horse',
					prefs: value,
				},
			}),
		).toMatchObject({ value: { input: { prefs: value } } })
	})

	it('takes any value without a schema it can export', () => {
		const field = scalar('data', 'json', { optional: true })
		expect(fieldProperty(field, false, 'test').json).toStrictEqual({})
		const throwing = {
			'~standard': {
				jsonSchema: {
					input: () => {
						throw new Error('no')
					},
				},
			},
		}
		expect(fieldProperty(field, false, 'test', throwing).json).toStrictEqual({})
		const odd = { '~standard': { jsonSchema: { input: () => 'odd' } } }
		expect(fieldProperty(field, false, 'test', odd).json).toStrictEqual({})
	})
})

it('an output schema passes its value through', () => {
	const output = outputSchema<string>({ type: 'string' })['~standard']
	expect(output.validate('x')).toStrictEqual({ value: 'x' })
	expect(output.jsonSchema.output()).toStrictEqual({ type: 'string' })
})

describe('a password or an email too long to hold its characters', () => {
	// Four units, one character in NFKC: an alpha with three marks.
	const alpha = '\u03B1\u0314\u0342\u0345'

	it('is refused before NFKC or NFC reads it (D-353)', () => {
		const normalize = vi.spyOn(String.prototype, 'normalize')
		const longest = alpha.repeat(256)
		expect(passwordOf(longest)).toStrictEqual({ value: 'ᾇ'.repeat(256) })
		expect(normalize).toHaveBeenCalledTimes(1)
		const hostile = `${longest}a`
		expect(normalized(hostile)).toBeUndefined()
		expect(passwordOf(hostile)).toStrictEqual({
			message: 'A password has 8 to 256 characters.',
			code: 'PASSWORD_LENGTH',
		})
		const email = `${'a'.repeat(1004)}@example.com`
		expect(emailOf(` ${email} `)).toStrictEqual({
			message: 'Expected an email address.',
		})
		expect(normalize).toHaveBeenCalledTimes(2)
		expect(emailOf(`${email}m`)).toStrictEqual({
			message: 'Expected an email address.',
		})
		expect(normalize).toHaveBeenCalledTimes(2)
		normalize.mockRestore()
	})
})

describe('a password or an email that hides what it holds', () => {
	it('refuses a password with a lone surrogate, which UTF-8 hashes as another', () => {
		// Each turns into U+FFFD: both would match the same hash.
		for (const password of ['secret \uD800 one', 'secret \uDC00 one']) {
			expect(passwordOf(password)).toStrictEqual({
				message: 'Expected text without a lone surrogate.',
			})
			expect(normalized(password)).toBeUndefined()
		}
		expect(passwordOf('secret \u{1F600} one')).toStrictEqual({
			value: 'secret \u{1F600} one',
		})
	})

	it.each([
		['a zero-width space', 'ada\u200B@example.com'],
		['a direction override', 'ada@exa\u202Emple.com'],
		['a soft hyphen', 'a\u00ADda@example.com'],
		['a control character', 'ada\u0007@example.com'],
		['a lone surrogate', 'ada\uD800@example.com'],
	])('refuses an email with %s', (_, email) => {
		expect(emailOf(email)).toStrictEqual({
			message: 'Expected an email address.',
		})
	})

	it('takes an email in any script', () => {
		expect(emailOf('Zoë@Exämple.com')).toStrictEqual({
			value: 'zoë@exämple.com',
		})
	})
})
