// auth's rules (D-10, D-79, D-181, D-241), on the caller alone, and the
// types of isOwner.
import { asUser } from '@ultimabase/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { Caller, Register, UserOf } from 'ultimabase'
import { defineFunction, master } from 'ultimabase'
import { isAuthenticated, isOwner, signedIn, signedInRun } from './index.ts'

const ada = asUser({ id: 'ada' })
const anonymous: Caller = { kind: 'anonymous' }

describe('auth’s rules', () => {
	it('isAuthenticated is true for a user only', () => {
		expect(isAuthenticated({ caller: ada })).toBe(true)
		expect(isAuthenticated({ caller: anonymous })).toBe(false)
		expect(isAuthenticated({ caller: master })).toBe(false)
	})

	it('signedIn passes the user, and is false for anyone else', () => {
		const rule = signedIn(({ user }: { user: { id: string } }) => ({
			author: { id: user.id },
		}))
		expect(rule({ caller: ada })).toStrictEqual({ author: { id: 'ada' } })
		expect(rule({ caller: anonymous })).toBe(false)
	})

	it('signedInRun passes the user, and refuses anyone else', () => {
		const run = signedInRun(({ user }: { user: { id: string } }) => user.id)
		expect(run({ caller: ada })).toBe('ada')
		for (const caller of [anonymous, master]) {
			expect(() => run({ caller })).toThrow(
				expect.objectContaining({
					code: 'UNAUTHENTICATED',
					message: 'This function needs a signed-in user.',
				}),
			)
		}
		// Its facts come from the function, with `user` added.
		defineFunction({
			name: 'whoAmI',
			run: signedInRun(({ caller, client, user }) => {
				expectTypeOf(user).toEqualTypeOf<UserOf<Register>>()
				expectTypeOf(caller).toEqualTypeOf<Caller>()
				expectTypeOf(client).not.toBeAny()
			}),
		})
	})

	// What they hold runs in an application: ownership.test.ts (D-411).
	it('isOwner takes the names its facts allow', () => {
		const owner = isOwner<{ readonly caller: Caller }, 'author'>('author')
		// @ts-expect-error -- typed facts need a record.
		owner({ caller: ada })
		type Read = {
			readonly caller: Caller
			readonly operation: 'read'
			readonly where: (filter: {
				readonly author?: { readonly is?: { readonly id?: string } }
				readonly title?: string
			}) => object
		}
		expectTypeOf(isOwner<Read, 'author'>('author')).returns.toEqualTypeOf<
			object | false
		>()
		// @ts-expect-error -- a read filters on a `one` relation only.
		isOwner<Read, 'title'>('title')
	})
})
