// auth with two user models (D-411): each signs in callers of its own kind,
// keeps its sessions and accounts in its own copies, and has its own viewer
// and command; one token and one cookie serve every kind.
import { afterEach, describe, expect, it } from 'vitest'
import type { Caller } from 'ultimabase'
import { copyOf } from 'ultimabase'
import { AuthAccount } from './accounts.ts'
import type { SignIn } from './index.ts'
import { AuthSession } from './sessions.ts'
import {
	bearer,
	callerOf,
	cookie,
	functionNamed,
	given,
	graphqlOf,
	M,
	signIn,
	StaffMember,
	started,
	User,
	UserAuthAccount,
	UserAuthSession,
} from './test/app.ts'

const StaffAuthSession = copyOf(AuthSession, 'StaffMember')
const StaffAuthAccount = copyOf(AuthAccount, 'StaffMember')

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
	await stop?.()
	stop = undefined
})

/** Ada, a user, and Sam, a staff member, each signed in. */
async function server(seen: SignIn[] = []) {
	const onSignIn = (signing: SignIn) => {
		seen.push(signing)
	}
	const running = await started(undefined, [], { onSignIn }, [
		User,
		StaffMember,
	])
	stop = async () => running.app.stop()
	const { url, ada } = running
	const sam = await StaffMember.create(
		{ data: { email: 'sam@example.com' } },
		M,
	)
	const staff = await signIn(url, sam.id, {}, 'StaffMember')
	const user = await signIn(url, ada.id)
	return { url, ada, sam, staff, user }
}

describe('two user models', () => {
	it('sign in callers of each kind, each session in its model’s copy', async () => {
		const seen: SignIn[] = []
		const { url, ada, sam, staff, user } = await server(seen)
		expect((await callerOf(url, bearer(staff.token))).body).toMatchObject({
			kind: 'staff',
			user: { id: sam.id, email: sam.email },
		})
		expect((await callerOf(url, cookie(user.token))).body).toMatchObject({
			kind: 'user',
			user: { id: ada.id },
		})
		expect(seen).toMatchObject([
			{ kind: 'staff', user: { id: sam.id } },
			{ kind: 'user', user: { id: ada.id } },
		])
		const userIds = async (sessions: typeof UserAuthSession) =>
			(await sessions.findMany({ select: { user: true } }, M)).map(
				(session) => session.user?.id,
			)
		expect(await userIds(StaffAuthSession)).toStrictEqual([sam.id])
		expect(await userIds(UserAuthSession)).toStrictEqual([ada.id])
	})

	it('refuse signing in a model whose use does not list auth', async () => {
		const { ada } = await server()
		await expect(given.auth?.signIn('Note', ada.id)).rejects.toThrow(
			'auth signs in users of a model whose use lists it, not Note.',
		)
	})

	it('end a staff member’s session on sign-out, and revoke per model', async () => {
		const { url, sam, staff, user } = await server()
		const out = await graphqlOf(
			url,
			'mutation { signOut }',
			bearer(staff.token),
		)
		expect(out.body).toStrictEqual({ data: { signOut: true } })
		expect((await callerOf(url, bearer(staff.token))).status).toBe(401)
		const again = await signIn(url, sam.id, {}, 'StaffMember')
		// A user whose id is Sam's is not Sam.
		const notSam: Caller = { kind: 'user', user: { id: sam.id } }
		await expect(
			StaffMember.revokeSessions({ id: sam.id }, { as: notSam }),
		).rejects.toMatchObject({ code: 'ACCESS_DENIED' })
		await StaffMember.revokeSessions(
			{ id: sam.id },
			{ as: { kind: 'staff', user: sam } },
		)
		expect((await callerOf(url, bearer(again.token))).status).toBe(401)
		expect((await callerOf(url, bearer(user.token))).status).toBe(200)
	})

	it('re-read an updated staff member, and drop a deleted one, not the user', async () => {
		const { url, sam, staff, user } = await server()
		expect((await callerOf(url, bearer(staff.token))).status).toBe(200)
		const data = { email: 'samuel@example.com' }
		await StaffMember.update({ where: { id: sam.id }, data }, M)
		expect((await callerOf(url, bearer(staff.token))).body).toMatchObject({
			user: data,
		})
		await StaffMember.delete({ where: { id: sam.id } }, M)
		expect((await callerOf(url, bearer(staff.token))).status).toBe(401)
		expect((await callerOf(url, bearer(user.token))).status).toBe(200)
	})

	it('give each kind its viewer, null for a caller of another kind', async () => {
		const { url, ada, sam, staff } = await server()
		const read = await graphqlOf(
			url,
			'{ staffViewer { id } userViewer { id } }',
			bearer(staff.token),
		)
		expect(read.body).toStrictEqual({
			data: { staffViewer: { id: sam.id }, userViewer: null },
		})
		const asAda: Caller = { kind: 'user', user: ada }
		await expect(
			functionNamed('staffViewer').run(undefined, { as: asAda }),
		).resolves.toBeNull()
	})

	it('link one subject to an account in each model', async () => {
		const { ada, sam } = await server()
		const auth = given.auth
		await auth?.linkAccount('User', ada.id, 'password', 'same@example.com')
		await auth?.linkAccount(
			'StaffMember',
			sam.id,
			'password',
			'same@example.com',
		)
		await expect(
			auth?.accountOf('StaffMember', 'password', 'same@example.com'),
		).resolves.toStrictEqual({ userId: sam.id })
		await expect(auth?.subjectOf('User', ada.id, 'password')).resolves.toBe(
			'same@example.com',
		)
		expect(await StaffAuthAccount.count({}, M)).toBe(1)
		expect(await UserAuthAccount.count({}, M)).toBe(1)
	})
})
