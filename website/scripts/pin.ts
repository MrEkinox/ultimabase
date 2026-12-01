// A frozen version's install commands name its major version (D-436), so a
// reader of an older version installs the packages its pages describe.

/** Our packages: the kernel, the starter and the official plugins. */
const ours = /^(?:ultimabase|create-ultimabase|@ultimabase\/[a-z-]+)$/u

/** The page with each `npm` command line pinned to `major`. */
export function pinned(page: string, major: string): string {
	return page
		.split('\n')
		.map((line) =>
			/^npm (?:install|i|create)\b/u.test(line)
				? line
						.split(' ')
						.map((word) =>
							word === 'ultimabase@latest'
								? `ultimabase@${major}`
								: ours.test(word)
									? `${word}@${major}`
									: word,
						)
						.join(' ')
				: line,
		)
		.join('\n')
}
