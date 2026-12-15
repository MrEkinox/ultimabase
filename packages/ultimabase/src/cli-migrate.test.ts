// A sync's refusal names the newest migration holding all its statements,
// and stays as it was otherwise, a broken schema.json included (D-446).
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { namingWritten } from './cli-migrate.ts'
import { LosesData } from './migrate.ts'

const refusal = new LosesData(
	['UltimaBase did not sync Locker.'],
	['drop Locker.label', 'drop Locker.size'].map((sql) => ({
		sql,
		model: 'Locker',
		does: 'removed',
	})),
)

async function folder(files: Record<string, string>): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'ultimabase-naming-'))
	for (const [name, text] of Object.entries(files)) {
		await writeFile(join(dir, name), text)
	}
	return dir
}

const named = async (files: Record<string, string>) => {
	const error = await namingWritten(refusal, await folder(files))
	return error instanceof Error ? error.message.split('\n').at(-2) : error
}

describe('namingWritten (D-446)', () => {
	const both = 'drop Locker.label;\ndrop Locker.size;\n'

	it('names the newest file that holds every statement', async () => {
		const files = {
			'1_a.sql': both,
			'2_b.sql': both,
			'3_c.sql': 'drop Locker.label;\n',
			'schema.json': '{}',
		}
		expect(await named(files)).toBe('It is written in migrations/2_b.sql.')
	})

	it('keeps the refusal when no file holds every statement', async () => {
		const files = { '1_a.sql': 'drop Locker.label;\n', 'schema.json': '{}' }
		expect(await namingWritten(refusal, await folder(files))).toBe(refusal)
	})

	it('reads only the SQL files, whatever schema.json holds', async () => {
		const files = { '1_a.sql': both, 'schema.json': '<<<<<<< HEAD\n' }
		expect(await named(files)).toBe('It is written in migrations/1_a.sql.')
		const missing = await namingWritten(refusal, await folder({}))
		expect(missing).toBe(refusal)
	})
})
