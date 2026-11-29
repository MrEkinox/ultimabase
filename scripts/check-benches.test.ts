import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkBenches, exempt } from './check-benches.ts'

const manifest = (name: string) => JSON.stringify({ name })

/** A repository with every exempt package, `packages` and `files`. */
const workspace = (
	packages: Record<string, string>,
	files: Record<string, string> = {},
): string => {
	const root = mkdtempSync(join(tmpdir(), 'benches-'))
	const all = Object.fromEntries([...exempt].map((e) => [e, e]))
	for (const [folder, name] of Object.entries({ ...all, ...packages }))
		files[`packages/${folder}/package.json`] = manifest(name)
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true })
		writeFileSync(join(root, path), content)
	}
	return root
}

describe('checkBenches', () => {
	it('accepts a package a bench imports by name, a subpath or a relative path', () => {
		const root = workspace(
			{ core: 'core', acl: '@scope/acl', pg: '@scope/pg' },
			{
				'bench/a/bench.ts': "import { x } from 'core'\n",
				'bench/b/deep/case.ts': "import { y } from '@scope/acl/plugin'\n",
				'bench/c.ts': "import { z } from '../../packages/pg/src/adapter.ts'\n",
			},
		)
		expect(checkBenches(root)).toEqual([])
	})

	it('reports a package no bench imports, an exempt one aside', () => {
		const root = workspace(
			{ core: 'core', soft: '@scope/soft' },
			{
				// A longer name, a type benchmark and dependencies cover nothing.
				'bench/a.ts': "import 'core-extra'\nimport '@scope/soft-x'\n",
				'bench/typing/prototype/index.ts': "import '@scope/soft'\n",
				'bench/a/node_modules/x/index.ts': "import 'core'\n",
				'bench/b.ts':
					"import { asUser } from '../packages/testing/src/as-user.ts'\n",
				// A file beside the packages is no package.
				'packages/tsconfig.json': '{}',
			},
		)
		expect(checkBenches(root)).toEqual([
			'packages/core has no benchmark under bench/',
			'packages/soft has no benchmark under bench/',
		])
	})

	it('reports an exemption with no package', () => {
		const root = mkdtempSync(join(tmpdir(), 'benches-'))
		mkdirSync(join(root, 'packages'))
		expect(checkBenches(root)).toEqual(
			[...exempt].map((e) => `"${e}" is exempt, but there is no such package`),
		)
	})
})
