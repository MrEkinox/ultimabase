import { describe, expect, it } from 'vitest'
import { pinned } from './pin.ts'

describe('pinned', () => {
	it('creates an application at the major version', () => {
		expect(pinned('npm create ultimabase@latest my-app', '1')).toBe(
			'npm create ultimabase@1 my-app',
		)
	})

	it('pins our packages and leaves the others', () => {
		expect(
			pinned(
				[
					'```bash',
					'npm install @ultimabase/stripe stripe',
					'npm install -D @ultimabase/testing vitest',
					'npm i ultimabase create-ultimabase @sentry/node',
					'```',
				].join('\n'),
				'2',
			),
		).toBe(
			[
				'```bash',
				'npm install @ultimabase/stripe@2 stripe',
				'npm install -D @ultimabase/testing@2 vitest',
				'npm i ultimabase@2 create-ultimabase@2 @sentry/node',
				'```',
			].join('\n'),
		)
	})

	it('leaves the prose and the other commands', () => {
		const page = [
			'Run `npm install @ultimabase/acl` first.',
			'npm run dev @ultimabase/acl',
			'npx ultimabase migrate',
		].join('\n')
		expect(pinned(page, '1')).toBe(page)
	})
})
