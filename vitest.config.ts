import { globSync, readFileSync, readdirSync } from 'node:fs'
import { defineConfig } from 'vitest/config'

// PostgreSQL tests run in their own command so `yarn validate` stays fast (D-06).
const postgresTests = '**/*.postgres.test.ts'
// S3 tests need SeaweedFS from `compose.yaml` (D-152).
const s3Tests = '**/*.s3.test.ts'
// Stripe tests need a sandbox's key, and CI runs none of them (D-371).
const stripeTests = '**/*.stripe.test.ts'
// RevenueCat tests need a sandbox's key, and buy in a browser (D-463).
const revenueCatTests = '**/*.revenuecat.test.ts'
// Firebase tests need a project's service account, and a browser (D-474).
const fcmTests = '**/*.fcm.test.ts'
// Unit tests share their modules within a worker (D-304), except those that
// replace a module: they need their own copy of it.
const unitExcluded = [
	'**/node_modules/**',
	postgresTests,
	s3Tests,
	stripeTests,
	revenueCatTests,
	fcmTests,
]
const mocking = globSync('**/*.test.ts', { exclude: unitExcluded }).filter(
	(file) => /\bvi\.(?:do)?[mM]ock\(/.test(readFileSync(file, 'utf8')),
)

// Each package covers at least 90 % of its production code on every
// measure, on its own (D-85).
const floor = { lines: 90, statements: 90, functions: 90, branches: 90 }
// Packages only `yarn test:postgres` exercises; it sets COVERAGE to measure
// them, and `yarn test` leaves them out (D-98).
const postgresOnly = new Set(['postgres'])
const measured = process.env['COVERAGE'] === 'postgres'
const packages = readdirSync('packages', { withFileTypes: true })
	.filter((entry) => entry.isDirectory())
	.map((entry) => entry.name)
	.filter((name) => postgresOnly.has(name) === measured)

export default defineConfig({
	test: {
		// Vitest resolves `graphql` with the `development` condition; loading
		// graphql-http and graphql-ws through it too keeps one copy of `graphql`.
		server: { deps: { inline: ['graphql-http', 'graphql-ws'] } },
		coverage: {
			provider: 'v8',
			include: packages.map((name) => `packages/${name}/src/**/*.ts`),
			exclude: ['**/*.test.ts', '**/test/**'],
			reporter: ['text-summary', 'text'],
			thresholds: Object.fromEntries(
				packages.map((name) => [`packages/${name}/src/**`, floor]),
			),
		},
		projects: [
			{
				test: {
					name: 'unit',
					include: ['**/*.test.ts'],
					exclude: [...unitExcluded, ...mocking],
					isolate: false,
					setupFiles: ['scripts/test-shared.ts'],
				},
			},
			{
				test: { name: 'unit-mocking', include: mocking },
			},
			{
				test: {
					name: 'postgres',
					include: [postgresTests],
					// A zone whose old dates have an offset in seconds, which a
					// date written in local time loses.
					env: { TZ: 'Europe/Paris' },
					exclude: ['**/node_modules/**'],
				},
			},
			{
				test: {
					name: 's3',
					include: [s3Tests],
					exclude: ['**/node_modules/**'],
				},
			},
			{
				test: {
					name: 'stripe',
					include: [stripeTests],
					// An example's sandbox test needs that application's sandbox,
					// its catalog deployed (D-401).
					exclude: ['**/node_modules/**', 'examples/**'],
					// Each test waits for Stripe's events.
					testTimeout: 120_000,
					hookTimeout: 120_000,
				},
			},
			{
				test: {
					name: 'revenuecat',
					include: [revenueCatTests],
					exclude: ['**/node_modules/**', 'examples/**'],
					// A purchase in a browser; a renewal waits for a sandbox month.
					testTimeout: 120_000,
					hookTimeout: 120_000,
				},
			},
			{
				test: {
					name: 'fcm',
					// The example's own page and service worker, in a browser.
					include: [fcmTests],
					exclude: ['**/node_modules/**'],
					// Each test waits for Firebase, then for the notification.
					testTimeout: 120_000,
					hookTimeout: 120_000,
				},
			},
		],
	},
})
