// Checks that every package whose code runs in a server has a benchmark
// (D-422): some file under `bench/` imports it, by its name or by a relative
// path into `packages/<name>/`. `bench/typing` measures the compiler, not the
// server, so it covers nothing.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** The packages no server runs: a test helper and a project generator. */
export const exempt: ReadonlySet<string> = new Set([
	'create-ultimabase',
	'testing',
])

const skipped = new Set(['node_modules', 'generated', 'typing'])

const listFiles = (directory: string): string[] => {
	let entries: string[]
	try {
		entries = readdirSync(directory)
	} catch {
		return []
	}
	return entries.flatMap((entry) => {
		const path = join(directory, entry)
		if (statSync(path).isDirectory())
			return skipped.has(entry) ? [] : listFiles(path)
		return entry.endsWith('.ts') ? [path] : []
	})
}

const listPackages = (root: string): Map<string, string> => {
	const directory = join(root, 'packages')
	const names = new Map<string, string>()
	for (const entry of readdirSync(directory)) {
		let manifest: unknown
		try {
			manifest = JSON.parse(
				readFileSync(join(directory, entry, 'package.json'), 'utf8'),
			)
		} catch {
			continue
		}
		if (
			typeof manifest === 'object' &&
			manifest !== null &&
			'name' in manifest &&
			typeof manifest.name === 'string'
		)
			names.set(entry, manifest.name)
	}
	return names
}

const escaped = (text: string): string =>
	text.replaceAll(/[.*+?^${}()|[\]\\/-]/g, String.raw`\$&`)

/** Returns one message per package with no benchmark, and per stale exemption. An exempt package may still be imported, as a helper. */
export const checkBenches = (root: string): string[] => {
	const sources = listFiles(join(root, 'bench')).map((path) =>
		readFileSync(path, 'utf8'),
	)
	const packages = listPackages(root)
	const problems: string[] = []
	for (const [folder, name] of packages) {
		if (exempt.has(folder)) continue
		const imported = new RegExp(
			`['"](${escaped(name)}(/[^'"]*)?|[^'"]*packages/${escaped(folder)}/[^'"]*)['"]`,
		)
		if (!sources.some((source) => imported.test(source)))
			problems.push(`packages/${folder} has no benchmark under bench/`)
	}
	for (const folder of exempt) {
		if (!packages.has(folder))
			problems.push(`"${folder}" is exempt, but there is no such package`)
	}
	return problems
}

if (import.meta.main) {
	const problems = checkBenches(process.cwd())
	for (const problem of problems) console.error(problem)
	if (problems.length > 0) process.exitCode = 1
	else console.log('Every package a server runs has a benchmark.')
}
