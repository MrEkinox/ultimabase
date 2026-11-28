// auth's rules (D-10, D-79, D-181, D-241, D-411), on the caller alone, for
// the kinds they list, and the types of isOwner.
import { asUser } from '@ultimabase/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { Caller, Register, UserOf } from 'ultimabase'
import { defineFunction, master } from 'ultimabase'
import { isAuthenticated, isOwner, signedIn, signedInRun } from './index.ts'

const ada = asUser({ id: 'ada' })
const sam: Caller = { kind: 'staff', user: { id: 'sam' } }
const anonymous: Caller = { kind: 'anonymous' }

describe('auth’s rules', () => {
	it('isAuthenticated is true for a user of a kind it lists only', () => {
		const users = isAuthenticated('user')
		const either = isAuthenticated(['user', 'staff'])
		expect(
			[ada, sam, anonymous, master].map((caller) => users({ caller })),
		).toStrictEqual([true, false, false, false])
		expect(either({ caller: sam })).toBe(true)
		expect(either({ caller: master })).toBe(false)
	})

	it('signedIn passes the user of a kind it lists, and is false for anyone else', () => {
		const rule = signedIn('staff', ({ user }) => ({ author: { id: user.id } }))
		expect(rule({ caller: sam })).toStrictEqual({ author: { id: 'sam' } })
		expect(rule({ caller: ada })).toBe(false)
		expect(rule({ caller: anonymous })).toBe(false)
		const either = signedIn(['user', 'staff'], ({ user }) => user.id === 'ada')
		expect(either({ caller: ada })).toBe(true)
	})

	it('signedInRun passes the user of a kind it lists, and refuses anyone else', () => {
		const run = signedInRun('user', ({ user }) => user.id)
		expect(run({ caller: ada })).toBe('ada')
		for (const caller of [sam, anonymous, master]) {
			expect(() => run({ caller })).toThrow(
				expect.objectContaining({
					code: 'UNAUTHENTICATED',
					message: 'This function needs a signed-in user.',
				}),
			)
		}
		const either = signedInRun(['user', 'staff'], ({ user }) => user.id)
		expect(either({ caller: sam })).toBe('sam')
		expect(() => either({ caller: master })).toThrow(
			'This function needs a signed-in user or staff.',
		)
		// Its facts come from the function, with `user` added.
		defineFunction({
			name: 'whoAmI',
			run: signedInRun('user', ({ caller, client, user }) => {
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
