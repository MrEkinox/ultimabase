// Freezes the pages of `main` as the version `ultimabase` is at (D-155,
// D-436): its major version's folder in `content/versions` is replaced by a
// copy of `content/docs`, each include written out as the code block it
// stands for, so a published version no longer changes with the examples,
// and each install command pinned to the major version.
import {
	cpSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { pinned } from './pin.ts'
import { codeBlock, includesOf } from './regions.ts'

const website = '.'
const manifest: unknown = JSON.parse(
	readFileSync(join('..', 'packages', 'ultimabase', 'package.json'), 'utf8'),
)
const version: unknown = Reflect.get(Object(manifest), 'version')
const major =
	typeof version === 'string'
		? /^\d+(?=\.\d+\.\d+)/u.exec(version)?.[0]
		: undefined
if (major === undefined) throw new Error(`Not a version: ${String(version)}`)

const target = join('content', 'versions', major)
rmSync(target, { recursive: true, force: true })
cpSync(join('content', 'docs'), target, { recursive: true })
// The roadmap follows `main`, not a version: the site serves main's page in
// each version, at the place the menu keeps for it (D-192).
rmSync(join(target, 'roadmap.mdx'))

function inline(directory: string, pin: string): void {
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const path = join(directory, entry.name)
		if (entry.isDirectory()) inline(path, pin)
		else if (entry.name.endsWith('.mdx')) {
			const page = readFileSync(path, 'utf8')
			const frozen = includesOf(page).reduce(
				// A function, so that a `$` in the code is not a pattern.
				(text, include) =>
					text.replace(include.tag, () => codeBlock(website, include)),
				page,
			)
			writeFileSync(path, pinned(frozen, pin))
		}
	}
}
inline(target, major)

// The exact version names its tab in the sidebar; once a later major version
// ships, the sidebar shows this one as `v<major>` (lib/source.ts).
const meta = join(target, 'meta.json')
const root: unknown = JSON.parse(readFileSync(meta, 'utf8'))
writeFileSync(
	meta,
	`${JSON.stringify({ ...Object(root), title: `v${String(version)}`, description: `Version ${String(version)}` }, undefined, '\t')}\n`,
)
console.log(`Froze the pages of main as ${target}`)
