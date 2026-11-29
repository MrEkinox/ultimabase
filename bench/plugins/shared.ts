// What the plugin benchmark's suites share: a case and its measure, and an
// application started in a PostgreSQL schema of its own, each statement it
// runs counted.
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import type { Adapter, Logger } from 'ultimabase'
import { master } from 'ultimabase'
import { createAdapter } from '../../packages/postgres/src/adapter.ts'

export const M = { as: master }

export type Case = {
	readonly name: string
	/** Untimed: what one run needs, as the argument `run` gets. */
	readonly prepare?: () => Promise<string>
	readonly run: (prepared: string) => Promise<unknown>
	/** The operations one run does: times and statements are given per one. */
	readonly per?: number
}

export type Result = {
	readonly sent: readonly [number, number]
	readonly median: number
	readonly p95: number
}

/** What the cases of a running application know of it. */
export type Running = {
	/** Its HTTP server's address, when it has `httpPlugin`. */
	readonly origin: string
}

/** An application, as the benchmark starts and stops it. */
export type Startable = {
	start(): Promise<unknown>
	stop(): Promise<unknown>
}

/** An application and its cases, run once it started. */
export type Setup = {
	readonly app: (database: Adapter, logger: Logger) => Startable
	readonly cases: (running: Running) => Promise<readonly Case[]>
}

/** A plugin's cases, beside the same cases without it. */
export type Suite = {
	readonly plugin: string
	readonly with: Setup
	readonly without?: Setup
}

/** The value at `share` of the sorted `values`. */
const at = (values: readonly number[], share: number): number =>
	values[Math.min(values.length - 1, Math.floor(values.length * share))] ?? 0

export const waited = async (delay: number): Promise<void> =>
	new Promise((resolve) => {
		setTimeout(resolve, delay)
	})

async function measure(
	each: Case,
	runs: number,
	counted: () => number,
): Promise<Result> {
	const per = each.per ?? 1
	const times: number[] = []
	let fewest = Infinity
	let most = 0
	for (let index = -Math.ceil(runs / 10); index < runs; index += 1) {
		const prepared = (await each.prepare?.()) ?? ''
		const before = counted()
		const start = performance.now()
		await each.run(prepared)
		const time = performance.now() - start
		const count = (counted() - before) / per
		fewest = Math.min(fewest, count)
		most = Math.max(most, count)
		if (index >= 0) times.push(time / per)
	}
	times.sort((a, b) => a - b)
	return { sent: [fewest, most], median: at(times, 0.5), p95: at(times, 0.95) }
}

export async function query(
	url: string,
	statement: string,
): Promise<unknown[]> {
	const client = new Client({ connectionString: url })
	await client.connect()
	try {
		const result: { rows: unknown[] } = await client.query(statement)
		return result.rows
	} finally {
		await client.end()
	}
}

/** Silent but for errors; keeps the address the HTTP plugin listens on. */
function listening(): {
	readonly logger: Logger
	readonly origin: () => string
} {
	let origin = ''
	const logger: Logger = {
		info: (first: string | object) => {
			const said = typeof first === 'string' ? first : ''
			origin = /^Listening on (.*)\.$/.exec(said)?.[1] ?? origin
		},
		warn: () => undefined,
		error: (first: string | object, message?: string) => {
			console.error(message ?? first, typeof first === 'object' ? first : '')
		},
		child: () => logger,
	}
	return { logger, origin: () => origin }
}

/**
 * Starts the setup's application in a schema of its own, measures each of its
 * cases, then stops it and drops the schema.
 */
export async function measured(
	url: string,
	setup: Setup,
	runs: number,
): Promise<Map<string, Result>> {
	const schema = `bench_${randomUUID().replaceAll('-', '')}`
	await query(url, `create schema "${schema}"`)
	try {
		let statements = 0
		const separator = url.includes('?') ? '&' : '?'
		const options = encodeURIComponent(`-c search_path=${schema}`)
		const database = createAdapter({
			url: `${url}${separator}options=${options}`,
			log: () => {
				statements += 1
			},
		})
		const { logger, origin } = listening()
		const app = setup.app(database, logger)
		await app.start()
		try {
			const results = new Map<string, Result>()
			for (const each of await setup.cases({ origin: origin() })) {
				results.set(each.name, await measure(each, runs, () => statements))
			}
			return results
		} finally {
			await app.stop()
		}
	} finally {
		await query(url, `drop schema "${schema}" cascade`)
	}
}
