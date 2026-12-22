// The plugin benchmark: the statements and the time of each plugin's hot
// paths on PostgreSQL, beside the same operation on the same models without
// the plugin, so that an optimization can be compared with the run before it.
// `node bench/plugins/bench.ts --help`.
import { parseArgs } from 'node:util'
import { aclSuite } from './acl.ts'
import { creditsSuite } from './credits.ts'
import { fcmSuite } from './fcm.ts'
import { filesSuite, s3UrlsSuite } from './files.ts'
import { jobsSuite } from './jobs.ts'
import { maintenanceSuite } from './maintenance.ts'
import { sentrySuite } from './sentry.ts'
import type { Result, Suite } from './shared.ts'
import { measured, query } from './shared.ts'
import { revenueCatSuite } from './revenuecat.ts'
import { softDeleteSuite } from './soft-delete.ts'
import { stripeSuite } from './stripe.ts'

const usage = `node bench/plugins/bench.ts [--runs <n>] [--url <postgres url>]

  --runs  timed runs of each case, after a tenth as many untimed (200)
  --url   the PostgreSQL server; each application works in a schema of its
          own and drops it (BENCH_DATABASE_URL, else localhost:54318)`

// Sentry last: `Sentry.init` holds for the rest of the process.
const suites: readonly Suite[] = [
	aclSuite,
	softDeleteSuite,
	maintenanceSuite,
	jobsSuite,
	filesSuite,
	s3UrlsSuite,
	creditsSuite,
	stripeSuite,
	revenueCatSuite,
	fcmSuite,
	sentrySuite,
]

const { values } = parseArgs({
	options: {
		runs: { type: 'string', default: '200' },
		url: {
			type: 'string',
			default:
				process.env['BENCH_DATABASE_URL'] ??
				'postgres://postgres:postgres@localhost:54318/postgres',
		},
		help: { type: 'boolean', default: false },
	},
})
const runs = Number(values.runs)
if (values.help || !Number.isInteger(runs) || runs < 1) {
	console.log(usage)
	process.exit(values.help ? 0 : 1)
}

const count = (value: number): string =>
	Number.isInteger(value) ? String(value) : value.toFixed(1)
const sent = ({ sent: [fewest, most] }: Result): string =>
	fewest === most ? count(fewest) : `${count(fewest)}–${count(most)}`
const ms = (value: number): string => value.toFixed(2)
const cells = (result: Result | undefined): string =>
	result === undefined
		? '— | — | —'
		: `${sent(result)} | ${ms(result.median)} | ${ms(result.p95)}`

const [row] = await query(values.url, 'show server_version')
const version =
	typeof row === 'object' && row !== null && 'server_version' in row
		? String(row.server_version)
		: 'unknown'
const lines: string[] = []
for (const suite of suites) {
	const plugged = await measured(values.url, suite.with, runs)
	const plain =
		suite.without === undefined
			? new Map<string, Result>()
			: await measured(values.url, suite.without, runs)
	for (const [name, result] of plugged) {
		lines.push(
			`| ${suite.plugin} | ${name} | ${cells(result)} | ${cells(plain.get(name))} |`,
		)
	}
}

console.log(
	`${new Date().toISOString().slice(0, 10)}, Node ${process.version}, PostgreSQL ${version} at ${new URL(values.url).host}, ${runs} runs a case; times in ms.\n`,
)
console.log(
	'| Plugin | Case | Statements | Median | p95 | Without: statements | Without: median | Without: p95 |',
)
console.log('| --- | --- | --: | --: | --: | --: | --: | --: |')
for (const line of lines) console.log(line)
