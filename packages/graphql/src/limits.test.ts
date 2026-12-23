// What the plugin closes and opens (D-107): the token, pair, depth, row and
// root limits,
// introspection and suggestions in production, GraphiQL, and the
// application's middlewares before it.
import { routes } from '@ultimabase/http'
import { getIntrospectionQuery } from 'graphql'
import type { Adapter } from 'ultimabase'
import { memory } from 'ultimabase'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GraphqlOptions } from './index.ts'
import {
	asMaster,
	at,
	M,
	post,
	Post,
	seeded,
	started,
	User,
} from './test/app.ts'

afterEach(() => {
	vi.unstubAllEnvs()
})

/** Runs `check` against an application started with `options`. */
async function serving(
	options: GraphqlOptions,
	check: (url: string) => Promise<void>,
): Promise<void> {
	const running = await started(options)
	try {
		await check(`${running.url}${options.path ?? '/graphql'}`)
	} finally {
		await running.app.stop()
	}
}

const messages = (result: { errors?: readonly { message: string }[] }) =>
	result.errors?.map((error) => error.message)

describe('a list without first', () => {
	it('returns 100 rows, as D-55 says', async () => {
		await serving({ maxTake: 200 }, async (url) => {
			const ada = await User.create(
				{ data: { name: 'ada', email: 'ada@example.com' } },
				M,
			)
			for (let index = 0; index < 101; index++) {
				await Post.create(
					{
						data: {
							title: `${index}`,
							slug: `${index}`,
							status: 'draft',
							author: { connect: { id: ada.id } },
						},
					},
					M,
				)
			}
			const result = await post(
				url,
				`{ posts { edges { cursor } pageInfo { hasNextPage } } }`,
			)
			expect(at(result.data, 'posts', 'pageInfo', 'hasNextPage')).toBe(true)
			expect(at(result.data, 'posts', 'edges')).toHaveLength(100)
		})
	})
})

describe('the token limit', () => {
	it('refuses a document of more than 2,000 tokens before validating it', async () => {
		await serving({}, async (url) => {
			// Validating 12,000 copies of one field took 6 seconds.
			const repeated = `{ posts { ${'totalCount '.repeat(12_000)}} }`
			const begin = performance.now()
			expect(messages(await post(url, repeated))).toStrictEqual([
				'Syntax Error: Document contains more than 2000 tokens. Parsing aborted.',
			])
			expect(performance.now() - begin).toBeLessThan(1000)
			// 1,999 tokens, each field named once: graphql-js compares every two
			// fields of one name, which takes seconds under coverage.
			const aliases = Array.from({ length: 664 }, (_, i) => `a${i}: totalCount`)
			const longest = `{ posts { totalCount ${aliases.join(' ')} } }`
			expect((await post(url, longest)).errors).toBeUndefined()
		})
	})
})

const pairsOver = (key: string, times: string, pairs: string) => [
	`The document repeats "${key}" ${times} times under one name (${pairs} field pairs, at most 1,000). Ask for it once, or merge the fragments that repeat it.`,
]
const pairsRefused = [expect.stringMatching(/^The document repeats "/)]
const copies = (count: number, field = 'totalCount') =>
	`${field} `.repeat(count)

const edges = (count: number) => copies(count, 'edges { cursor }')
const keyed = (count: number) =>
	Array.from(
		{ length: count },
		(_, i) => `p: posts(first: ${i}) { totalCount }`,
	).join(' ')

describe('the pair bound', () => {
	it('refuses fields of one name making more than 1,000 pairs, Master too', async () => {
		await serving({}, async (url) => {
			// 44 copies make 946 pairs, and their cursors 946 identical ones,
			// a twentieth each: 993. 45 make 990 and 990 more: 1,039.5.
			expect(
				(await post(url, `{ posts { ${edges(44)}} }`)).errors,
			).toBeUndefined()
			expect(
				messages(await post(url, `{ posts { ${edges(45)}} }`)),
			).toStrictEqual(pairsOver('edges', '45', '1,040'))
			const begin = performance.now()
			const many = `{ posts { ${copies(1990)}} }`
			// 1,979,055 identical pairs, a twentieth each.
			const manyRefused = pairsOver('totalCount', '1,990', '98,953')
			expect(messages(await post(url, many))).toStrictEqual(manyRefused)
			expect(
				messages(await post(url, many, undefined, asMaster)),
			).toStrictEqual(manyRefused)
			// One key and other arguments: 460 ms of validation for 180 copies.
			expect(messages(await post(url, `{ ${keyed(180)} }`))).toStrictEqual(
				pairsOver('p', '180', '16,110'),
			)
			expect(performance.now() - begin).toBeLessThan(1000)
		})
	})

	it('counts two identical leaves for a twentieth of a pair (#359)', async () => {
		await serving({}, async (url) => {
			// 200 copies make 19,900 identical pairs, 201 make 20,100.
			const most = await post(url, `{ posts { ${copies(200)}} }`)
			expect(most.errors).toBeUndefined()
			const over = await post(url, `{ posts { ${copies(201)}} }`)
			expect(messages(over)).toStrictEqual(
				pairsOver('totalCount', '201', '1,005'),
			)
			// A fragment's own pairs are counted where it is defined, at the
			// same weight: its 19,900 and the 200 its spread adds make 20,100.
			const fragment = `fragment F on PostConnection { ${copies(200)}}`
			const beside = await post(
				url,
				`{ posts { ...F totalCount } } ${fragment}`,
			)
			expect(messages(beside)).toStrictEqual(
				pairsOver('totalCount', '200', '1,005'),
			)
			// Leaves that differ by a directive or an argument are compared in
			// full: 10,000 pairs, and the 9,900 identical ones within each half.
			for (const [one, other] of [
				['totalCount @include(if: true)', 'totalCount @skip(if: false)'],
				['totalCount(at: 1)', 'totalCount(at: 2)'],
			]) {
				const mixed = await post(
					url,
					`{ posts { ${copies(100, one)}${copies(100, other)}} }`,
				)
				expect(messages(mixed)).toStrictEqual(
					pairsOver('totalCount', '200', '10,495'),
				)
			}
		})
	})

	it('counts the fields merged from every copy of their parent', async () => {
		await serving({}, async (url) => {
			const twice = (count: number) =>
				`{ posts { ${edges(count)}} posts { ${edges(count)}} }`
			expect((await post(url, twice(22))).errors).toBeUndefined()
			expect(messages(await post(url, twice(23)))).toStrictEqual(pairsRefused)
			const inline = `{ posts { ... on PostConnection { ${edges(23)}} ${edges(23)}} }`
			expect(messages(await post(url, inline))).toStrictEqual(pairsRefused)
		})
	})

	it('counts a fragment spread twice in one place once, and an unused one', async () => {
		await serving({}, async (url) => {
			const fragment = `fragment F on PostConnection { ${edges(30)}}`
			const spread = await post(url, `{ posts { ...F ...F } } ${fragment}`)
			expect(spread.errors).toBeUndefined()
			const unused = `{ posts { totalCount } } fragment U on PostConnection { ${edges(46)}}`
			expect(messages(await post(url, unused))).toStrictEqual(pairsRefused)
			// A cycle or a missing fragment, which validation then refuses.
			const cycle = await post(
				url,
				`{ posts { ...A ...M } } fragment A on PostConnection { ...A }`,
			)
			expect(cycle.errors).toBeDefined()
		})
	})

	it('refuses fragments doubling at each level without walking each path', async () => {
		await serving({ introspection: true }, async (url) => {
			expect((await post(url, doubling(8, true))).errors).toBeUndefined()
			const begin = performance.now()
			const result = await post(url, doubling(24, true))
			expect(messages(result)).toStrictEqual(pairsRefused)
			expect(performance.now() - begin).toBeLessThan(1000)
		})
	})

	it('lets the introspection query through', async () => {
		await serving({ introspection: true }, async (url) => {
			const result = await post(url, getIntrospectionQuery())
			expect(result.errors).toBeUndefined()
		})
	})
})

describe('a count', () => {
	it('is read once for a connection, however many aliases ask', async () => {
		const base = memory()
		let counts = 0
		const counting: Adapter = {
			...base,
			count: async (read) => {
				counts += 1
				return base.count(read)
			},
		}
		const running = await started({}, counting)
		try {
			const result = await post(
				`${running.url}/graphql`,
				`{ posts { a: totalCount b: totalCount totalCount } }`,
			)
			expect(result).toStrictEqual({
				data: { posts: { a: 0, b: 0, totalCount: 0 } },
			})
			expect(counts).toBe(1)
		} finally {
			await running.app.stop()
		}
	})
})

describe('the depth limit', () => {
	it('refuses a document deeper than maxDepth, unless Master asks', async () => {
		await serving({ maxDepth: 3 }, async (url) => {
			// users, posts, author and name: a connection's and an edge's fields
			// are no level (D-185).
			const deep = `{ users { edges { node {
				posts { edges { node { author { name } } } }
			} } } }`
			expect(messages(await post(url, deep))).toStrictEqual([
				'The document is nested 4 levels deep; the most is 3.',
			])
			const master = await post(url, deep, undefined, asMaster)
			expect(master.errors).toBeUndefined()
			const fragments = await post(
				url,
				`{ ...Root } fragment Root on Query {
					users { ... on UserConnection { edges { ...Edge } } }
				}
				fragment Edge on UserEdge {
					node { posts { edges { node { author { name } } } } }
				}`,
			)
			expect(messages(fragments)).toStrictEqual([
				'The document is nested 4 levels deep; the most is 3.',
			])
			const shallow = await post(url, `{ users { edges { cursor } } }`)
			expect(shallow.errors).toBeUndefined()
		})
	})

	it('counts each relation an orderBy goes through as a level (D-134)', async () => {
		await serving({ maxDepth: 2 }, async (url) => {
			const through = `query ($orderBy: [PostOrderByInput!]) { posts(orderBy: $orderBy) { totalCount } }`
			const one = { orderBy: [{ author: { name: 'asc' } }] }
			expect((await post(url, through, one)).errors).toBeUndefined()
			const two = {
				orderBy: [{ title: 'asc' }, { author: { posts: { _count: 'asc' } } }],
			}
			expect(messages(await post(url, through, two))).toStrictEqual([
				'The document is nested 3 levels deep, its orderBy included; the most is 2.',
			])
			const master = await post(url, through, two, asMaster)
			expect(master.errors).toBeUndefined()
		})
	})

	it('does not count introspection', async () => {
		await serving({ maxDepth: 3 }, async (url) => {
			const result = await post(url, getIntrospectionQuery())
			expect(result.errors).toBeUndefined()
		})
	})

	it('measures a fragment cycle or a missing fragment without looping', async () => {
		await serving({}, async (url) => {
			const cycle = await post(
				url,
				`{ ...A } fragment A on Query { ...B } fragment B on Query { ...A }`,
			)
			expect(messages(cycle)?.[0]).toContain('Cannot spread fragment "A"')
			const missing = await post(url, `{ ...Missing }`)
			expect(messages(missing)).toStrictEqual(['Unknown fragment "Missing".'])
		})
	})
})

/** Each post's author's posts: 100 + 100 + 100 × 100 rows by default. */
const nested = (alias: string) =>
	`${alias}: posts { edges { node { author { posts { pageInfo { hasNextPage } } } } } }`

/** A write that returns 10,201 rows: its own, 100 posts, their authors and theirs. */
const create = (alias: string) =>
	`${alias}: createUser(data: { name: "${alias}", email: "${alias}@example.com" }) {
			posts(first: 100) { edges { node { author { posts(first: 100) { pageInfo { hasNextPage } } } } } }
		}`

// Each fragment spreads the previous one twice: 2^n visits for a validator
// that walks a fragment once per path. `merging` spreads it where its fields
// merge with the fragment's own, which the pair bound refuses past a dozen.
function doubling(n: number, merging = false): string {
	const fragments = ['fragment F0 on __Type { name }']
	for (let index = 1; index <= n; index++) {
		const previous = `F${index - 1}`
		fragments.push(
			merging
				? `fragment F${index} on __Type { ...${previous} ofType { ...${previous} } }`
				: `fragment F${index} on __Type { a: ofType { ...${previous} } b: ofType { ...${previous} } }`,
		)
	}
	return `{ __type(name: "Query") { ...F${n} } } ${fragments.join(' ')}`
}

describe('the introspection depth limit', () => {
	it('refuses three nested lists, through fragments too', async () => {
		await serving({}, async (url) => {
			const refused = ['Maximum introspection depth exceeded']
			const three = `{ __schema { types { fields { type { fields { type { fields { name } } } } } } } }`
			expect(messages(await post(url, three))).toStrictEqual(refused)
			const spread = await post(
				url,
				`{ __type(name: "Query") { ...A } }
				fragment A on __Type { fields { type { ...B } } }
				fragment B on __Type { interfaces { fields { name } } }`,
			)
			expect(messages(spread)).toStrictEqual(refused)
			const two = `{ __schema { types { fields { type { fields { name } } } } } }`
			expect((await post(url, two)).errors).toBeUndefined()
		})
	})

	it('refuses a field asked twice under other names (D-481)', async () => {
		await serving({ introspection: true }, async (url) => {
			const refused = [
				'The introspection asks for a field twice under other names. Ask for it once.',
			]
			for (const twice of [
				'{ __schema { a: types { name } b: types { name } } }',
				'{ __schema { types { fields { a: name b: name } } } }',
				'{ a: __schema { types { name } } b: __schema { types { name } } }',
				'{ __schema { ...A b: types { name } } } fragment A on __Schema { a: types { name } }',
			]) {
				expect(messages(await post(url, twice))).toStrictEqual(refused)
			}
			// Another name alone, or two types, multiply nothing.
			for (const once of [
				'{ s: __schema { t: types { name } } }',
				'{ a: __type(name: "User") { name } b: __type(name: "Post") { name } }',
				'{ a: __typename b: __typename }',
			]) {
				expect((await post(url, once)).errors).toBeUndefined()
			}
			const names = Array.from({ length: 21 }, (_, n) => `n${n}: __typename`)
			const named = await post(url, `{ ${names.join(' ')} }`)
			expect(named.errors).toBeUndefined()
			const types = Array.from(
				{ length: 21 },
				(_, index) => `t${index}: __type(name: "User") { name }`,
			)
			expect(messages(await post(url, `{ ${types.join(' ')} }`))).toStrictEqual(
				[
					'The document asks for more than 20 root fields, a totalCount counted as one more. Send several documents.',
				],
			)
		})
	})

	it('measures each fragment once, in production too', async () => {
		vi.stubEnv('NODE_ENV', 'production')
		await serving({}, async (url) => {
			// graphql-js's own rule took 2.4 seconds on these 1.5 KB.
			const document = doubling(24)
			const begin = performance.now()
			const result = await post(url, document)
			expect(messages(result)?.[0]).toContain('introspection has been disabled')
			expect(performance.now() - begin).toBeLessThan(1000)
		})
	})
})

/** `count` aliases of `field`, a post's title by default. */
const aliased = (count: number, field = 'title') =>
	Array.from({ length: count }, (_, i) => `a${i}: ${field}`).join(' ')

/** Users under a page of none, `first` of their posts and their authors' `posts`. */
const unread = (first: number, posts: number) =>
	`{ users(first: 0) { edges { node { posts(first: ${first}) { edges { node { author { posts(first: ${posts}) { edges { cursor } } } } } } } } } }`

describe('the row budget', () => {
	it('refuses a document that may return more than 20,000 rows, unless Master asks', async () => {
		await serving({}, async (url) => {
			const one = await post(url, `{ ${nested('a')} }`)
			expect(one.errors).toBeUndefined()
			const two = `{ ${nested('a')} ${nested('b')} }`
			expect(messages(await post(url, two))).toStrictEqual([
				'The document asks for more than 20,000 rows. Ask for fewer with first or last.',
			])
			const master = await post(url, two, undefined, asMaster)
			expect(master.errors).toBeUndefined()
			// Refused before it runs: running it would deny the anonymous write.
			const writes = await post(
				url,
				`mutation { ${create('a')} ${create('b')} }`,
			)
			expect(messages(writes)).toStrictEqual([
				'The document asks for more than 20,000 rows. Ask for fewer with first or last.',
			])
		})
	})

	it('counts take for a list without first, with a negative one, or counted', async () => {
		await serving({ maxRows: 150 }, async (url) => {
			const refused = [
				'The document asks for more than 150 rows. Ask for fewer with first or last.',
			]
			const twice = `{ a: posts { totalCount } b: posts { totalCount } }`
			expect(messages(await post(url, twice))).toStrictEqual(refused)
			const negative = `{ a: posts(first: -5) { totalCount } b: posts(last: -5) { totalCount } }`
			expect(messages(await post(url, negative))).toStrictEqual(refused)
			const counts = `{ a: posts(first: 1) { totalCount } b: posts(first: 1) { totalCount } }`
			expect(messages(await post(url, counts))).toStrictEqual(refused)
			const pages = await post(
				url,
				`{ a: posts(first: 1) { edges { cursor } } b: posts(first: 1) { edges { cursor } } }`,
			)
			expect(pages.errors).toBeUndefined()
			const single = `{ user(where: { name: "ada" }) { posts(first: 100) { pageInfo { hasNextPage } } } posts(first: 50) { totalCount } }`
			expect(messages(await post(url, single))).toStrictEqual(refused)
		})
	})

	it('counts a fragment spread twice once, and no skipped or empty list', async () => {
		await serving({ maxRows: 150 }, async (url) => {
			const spread = await post(
				url,
				`{ ...A ...A } fragment A on Query { posts { totalCount } }`,
			)
			expect(spread.errors).toBeUndefined()
			const skipped = await post(
				url,
				`{ a: posts @skip(if: true) { totalCount } b: posts { totalCount } }`,
			)
			expect(skipped.errors).toBeUndefined()
			const empty = await post(
				url,
				`{ a: posts(first: 0) { edges { node { author { posts { pageInfo { hasNextPage } } } } } } b: posts { totalCount } }`,
			)
			expect(empty.errors).toBeUndefined()
		})
	})

	it('counts the row each connection reads past its page, returned or not (D-480)', async () => {
		await serving({ maxRows: 10 }, async (url) => {
			const refused = [
				'The document reads more than 20 rows, the one past each page included. Nest fewer lists.',
			]
			// None returned; read: 1 user, 2 posts, 2 authors, 2 x 8 posts.
			expect(messages(await post(url, unread(1, 7)))).toStrictEqual(refused)
			// 1 + 2 + 2 + 2 x 7 = 19.
			expect((await post(url, unread(1, 6))).errors).toBeUndefined()
			// 1 + 1 + 1 + 18 = 21, under a page of no row.
			expect(messages(await post(url, unread(0, 17)))).toStrictEqual(refused)
			const master = await post(url, unread(1, 7), undefined, asMaster)
			expect(master.errors).toBeUndefined()
		})
	})

	it('counts a nested totalCount as the root one, take rows at least', async () => {
		await serving({ maxRows: 150 }, async (url) => {
			const counted = `{ users(first: 3) { edges { node { posts(first: 1) { totalCount } } } } }`
			expect(messages(await post(url, counted))).toStrictEqual([
				'The document asks for more than 150 rows. Ask for fewer with first or last.',
			])
			const paged = `{ users(first: 3) { edges { node { posts(first: 1) { edges { cursor } } } } } }`
			expect((await post(url, paged)).errors).toBeUndefined()
		})
	})

	it('counts maxTake for a list asking more, which the list then refuses', async () => {
		await serving({ maxRows: 5 }, async (url) => {
			const result = await post(
				url,
				`{ users(first: 50) { edges { cursor } } }`,
			)
			expect(messages(result)).toStrictEqual(['first is at most 3 on User.'])
		})
	})

	it('names take with pagination: list', async () => {
		await serving({ pagination: 'list', maxRows: 150 }, async (url) => {
			const result = await post(
				url,
				`{ a: posts { title } b: posts { title } }`,
			)
			expect(messages(result)).toStrictEqual([
				'The document asks for more than 150 rows. Ask for fewer with take.',
			])
		})
	})

	it('reads no row past a list, with pagination: list', async () => {
		await serving({ pagination: 'list', maxRows: 5 }, async (url) => {
			// 5 rows; a connection of each would read 2 + 4 + 4 + 8 + 8.
			const deep = `{ users(take: 1) { posts(take: 1) { author { posts(take: 1) { author { name } } } } } }`
			expect((await post(url, deep)).errors).toBeUndefined()
		})
	})
})

describe('the value budget (D-349)', () => {
	it('refuses more than 50 values a row of maxRows, unless Master asks', async () => {
		await serving({ maxRows: 2 }, async (url) => {
			// __typename and posts count 1 value; edges, node and each title 2.
			const most = `{ __typename posts(first: 2) { edges { node { ${aliased(47)} } } } }`
			expect((await post(url, most)).errors).toBeUndefined()
			const more = `{ __typename posts(first: 2) { edges { node { ${aliased(47)} __typename } } } }`
			expect(messages(await post(url, more))).toStrictEqual([
				'The document returns more than 100 values. Select fewer fields, aliases or rows.',
			])
			const master = await post(url, more, undefined, asMaster)
			expect(master.errors).toBeUndefined()
		})
	})

	it('counts a field under a page of no row as one value', async () => {
		await serving({ maxRows: 2 }, async (url) => {
			// posts, edges, node and 97 titles.
			const most = `{ posts(first: 0) { edges { node { ${aliased(97)} } } } }`
			expect((await post(url, most)).errors).toBeUndefined()
			const more = `{ posts(first: 0) { edges { node { ${aliased(98)} } } } }`
			expect(messages(await post(url, more))).toStrictEqual([
				'The document returns more than 100 values. Select fewer fields, aliases or rows.',
			])
		})
	})

	it('names the rows first, when both are past their budget', async () => {
		await serving({ maxRows: 2 }, async (url) => {
			const both = `{ posts(first: 3) { edges { node { ${aliased(60)} } } } }`
			expect(messages(await post(url, both))).toStrictEqual([
				'The document asks for more than 2 rows. Ask for fewer with first or last.',
			])
		})
	})

	it('stops counting past the budget', async () => {
		// 1,500,000 titles: counting them all took 1.2 s of the loop.
		const fanned = `{ posts(first: 1) { ...E } }
			fragment E on PostConnection { ${aliased(100, 'edges { ...N }')} }
			fragment N on PostEdge { ${aliased(100, 'node { ...T }')} }
			fragment T on Post { ${aliased(150)} }`
		await serving({ maxRows: 2 }, async (url) => {
			const begin = performance.now()
			expect(messages(await post(url, fanned))).toStrictEqual([
				'The document returns more than 100 values. Select fewer fields, aliases or rows.',
			])
			expect(performance.now() - begin).toBeLessThan(1000)
		})
	})
})

const rootsRefused = [
	'The document asks for more than 20 root fields, a totalCount counted as one more. Send several documents.',
]
const roots = (count: number, select: string) =>
	`{ ${Array.from({ length: count }, (_, i) => `a${i}: posts(first: 1) { ${select} }`).join(' ')} }`

describe('the root cap', () => {
	it('refuses more than 20 root fields, unless Master asks', async () => {
		await serving({}, async (url) => {
			const most = await post(url, roots(20, 'edges { cursor }'))
			expect(most.errors).toBeUndefined()
			const more = roots(21, 'edges { cursor }')
			expect(messages(await post(url, more))).toStrictEqual(rootsRefused)
			const master = await post(url, more, undefined, asMaster)
			expect(master.errors).toBeUndefined()
			const writes = Array.from(
				{ length: 21 },
				(_, i) => `d${i}: deletePost(where: { id: "${i}" }) { id }`,
			)
			const deletes = await post(url, `mutation { ${writes.join(' ')} }`)
			expect(messages(deletes)).toStrictEqual(rootsRefused)
		})
	})

	it('counts a totalCount as one more, and a field asked twice once', async () => {
		await serving({}, async (url) => {
			const counted = await post(url, roots(10, 'totalCount'))
			expect(counted.errors).toBeUndefined()
			const more = await post(url, roots(11, 'totalCount'))
			expect(messages(more)).toStrictEqual(rootsRefused)
			const same = `{ ${'posts(first: 1) { totalCount } '.repeat(21)}}`
			expect((await post(url, same)).errors).toBeUndefined()
		})
	})
})

describe('a fragment spread twice at each level', () => {
	it('is read once per level, not once per path', async () => {
		await serving({}, async (url) => {
			await seeded()
			const levels = 20
			const fragments = Array.from(
				{ length: levels },
				(_, index) =>
					`fragment F${index} on Post { ...F${index + 1} ...F${index + 1} }`,
			).join(' ')
			const result = await post(
				url,
				`{ posts(first: 1) { edges { node { ...F0 } } } } ${fragments}
				fragment F${levels} on Post { title }`,
			)
			expect(result.errors).toBeUndefined()
			expect(at(result.data, 'posts', 'edges', 0, 'node', 'title')).toBeTypeOf(
				'string',
			)
		})
	})
})

describe('in production', () => {
	it('closes introspection and suggestions', async () => {
		vi.stubEnv('NODE_ENV', 'production')
		await serving({}, async (url) => {
			await seeded()
			const schema = await post(url, `{ __schema { types { name } } }`)
			expect(messages(schema)?.[0]).toContain('introspection has been disabled')
			const typo = await post(url, `{ usr(where: { name: "ada" }) { id } }`)
			expect(messages(typo)).toStrictEqual([
				'Cannot query field "usr" on type "Query".',
			])
			const value = await post(
				url,
				`query ($s: PostStatus!) { posts(where: { status: { equals: $s } }) { totalCount } }`,
				{ s: 'publishd' },
			)
			expect(messages(value)?.[0]).not.toContain('Did you mean')
			const page = await fetch(url, { headers: { accept: 'text/html' } })
			// graphql-http answers a GET it cannot serve as JSON.
			expect(page.status).toBe(406)
		})
	})

	it('reopens both with introspection: true', async () => {
		vi.stubEnv('NODE_ENV', 'production')
		await serving({ introspection: true }, async (url) => {
			const schema = await post(url, `{ __schema { queryType { name } } }`)
			expect(schema).toStrictEqual({
				data: { __schema: { queryType: { name: 'Query' } } },
			})
			const typo = await post(url, `{ usr(where: { name: "ada" }) { id } }`)
			expect(messages(typo)?.[0]).toContain('Did you mean "user"')
		})
	})
})

describe('a value the schema refuses', () => {
	it('is named by its error, never printed', async () => {
		await serving({}, async (url) => {
			const query = `query ($w: PostWhereInput) { posts(where: $w) { totalCount } }`
			const typo = { title: { equals: 'secret-1' }, titl: 1 }
			expect(messages(await post(url, query, { w: typo }))).toStrictEqual([
				'Variable "$w" has invalid value: Expected value of type "PostWhereInput" not to include unknown field "titl". Did you mean "title"?',
			])
			expect(messages(await post(url, query, { w: 'secret-2' }))).toStrictEqual(
				[
					'Variable "$w" has invalid value: Expected value of type "PostWhereInput" to be an object.',
				],
			)
			const list = { title: { equals: ['secret-3'] } }
			expect(messages(await post(url, query, { w: list }))).toStrictEqual([
				'Variable "$w" has invalid value at .title.equals: String cannot represent a non string value.',
			])
			const status = `query ($s: PostStatus) { posts(where: { status: { equals: $s } }) { totalCount } }`
			expect(
				messages(await post(url, status, { s: 'secret"5' })),
			).toStrictEqual([
				'Variable "$s" has invalid value: The value does not exist in "PostStatus" enum.',
			])
			const literal = `{ posts(where: { titl: "secret-4" }) { totalCount } }`
			expect(messages(await post(url, literal))).toStrictEqual([
				'Expected value of type "PostWhereInput" not to include unknown field "titl". Did you mean "title"?',
			])
		})
	})
})

describe('outside production', () => {
	it('logs where GraphiQL is, but not in production', async () => {
		const running = await started({ path: '/api' })
		await running.app.stop()
		expect(running.lines).toContainEqual({
			level: 'info',
			first: `GraphiQL on ${running.url}/api.`,
		})
		vi.stubEnv('NODE_ENV', 'production')
		const quiet = await started()
		await quiet.app.stop()
		const graphiql = quiet.lines.filter((line) =>
			String(line.first).startsWith('GraphiQL'),
		)
		expect(graphiql).toStrictEqual([])
	})

	it('serves GraphiQL to a browser, at the path given', async () => {
		await serving({ path: '/api' }, async (url) => {
			const page = await fetch(url, {
				headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
			})
			expect(page.status).toBe(200)
			expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
			const html = await page.text()
			expect(html).toContain('https://esm.sh/graphiql@5.4.0')
			expect(html).toContain('createGraphiQLFetcher({ url: "/api" })')
			const typo = await post(url, `{ usr(where: { name: "ada" }) { id } }`)
			expect(messages(typo)?.[0]).toContain('Did you mean "user"')
			const value = await post(
				url,
				`query ($s: PostStatus!) { posts(where: { status: { equals: $s } }) { totalCount } }`,
				{ s: 'publishd' },
			)
			expect(messages(value)?.[0]).toContain('Did you mean the enum value')
		})
	})
})

describe('a middleware of the application', () => {
	it('may read the body before the document runs', async () => {
		const reading = routes().use(async (c, next) => {
			if (c.req.method === 'POST') await c.req.json()
			await next()
		})
		const running = await started({}, undefined, [reading])
		try {
			const result = await post(`${running.url}/graphql`, `{ __typename }`)
			expect(result).toStrictEqual({ data: { __typename: 'Query' } })
		} finally {
			await running.app.stop()
		}
	})
})

const query =
	'query ($where: PostWhereInput) { posts(where: $where) { totalCount } }'
/** A filter `levels` deep, its `NOT`s around one title, as JSON text. */
const nots = (levels: number) =>
	`${'{"NOT":'.repeat(levels - 1)}{"title":{"equals":"one"}}${'}'.repeat(levels - 1)}`
/** `where` sent as a variable, as text: JSON.stringify runs out of stack. */
async function sent(url: string, where: string) {
	const response = await fetch(url, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...asMaster },
		body: `{"query":${JSON.stringify(query)},"variables":{"where":${where}}}`,
	})
	const result: unknown = await response.json()
	return at(result, 'errors')
}
const refused = (message: string) => [
	{ message, extensions: { code: 'BAD_USER_INPUT' } },
]

describe('a filter nested too deep (D-228)', () => {
	it('nests 32 levels, and is refused at the 33rd', async () => {
		await serving({}, async (url) => {
			expect(await sent(url, nots(32))).toBeUndefined()
			// `NOT` is a list in GraphQL: each level is its first item.
			const path = ['where', ...Array.from({ length: 32 }, () => 'NOT.0')]
			expect(await sent(url, nots(33))).toMatchObject(
				refused(
					`${path.join('.')}: the filter is nested more than 32 levels deep.`,
				),
			)
		})
	})

	it('is refused when graphql-js runs out of stack reading it', async () => {
		await serving({}, async (url) => {
			expect(await sent(url, nots(20_000))).toStrictEqual(
				refused('The variables are nested too deep.'),
			)
		})
	})
})

/** A json value `levels` arrays deep, around a number. */
const arrays = (levels: number): unknown =>
	Array.from({ length: levels }).reduce<unknown>((value) => [value], 1)

describe('a json value nested too deep (D-330)', () => {
	it('is written 1000 levels deep, and refused at the 1001st', async () => {
		await serving({}, async (url) => {
			const { ada } = await seeded()
			const createDeep = (meta: unknown) =>
				post(
					url,
					`mutation ($meta: JSON, $ada: ID!) { createPost(data: {
						title: "deep", slug: "deep", status: draft, views: 0,
						meta: $meta, author: { connect: { id: $ada } }
					}) { meta } }`,
					{ meta, ada },
					asMaster,
				)
			expect(await createDeep(arrays(1000))).toStrictEqual({
				data: { createPost: { meta: arrays(1000) } },
			})
			const refusedMeta = await createDeep(arrays(1001))
			expect(refusedMeta.errors?.[0]?.extensions).toMatchObject({
				code: 'VALIDATION_FAILED',
				details: {
					issues: [
						{
							path: ['meta'],
							message: 'Expected JSON data nested at most 1000 levels deep.',
						},
					],
				},
			})
		})
	})

	it('is refused in a filter at the 1001st level', async () => {
		await serving({}, async (url) => {
			const found = await post(
				url,
				'query ($meta: JSON) { posts(where: { meta: { equals: $meta } }) { totalCount } }',
				{ meta: arrays(1001) },
				asMaster,
			)
			expect(found.errors).toMatchObject(
				refused(
					'where.meta.equals: the json value is nested more than 1000 levels deep.',
				),
			)
		})
	})
})
