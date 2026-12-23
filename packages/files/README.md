# @ultimabase/files

Files for UltimaBase, in S3 or any S3-compatible storage. A client uploads a file, then writes its id in a row as any other value; a replaced or deleted file leaves the storage in the background after the commit, so no object is left without a row.

```bash
npm i @ultimabase/files
```

A file field: what it accepts, and values computed once at upload:

<!-- examples/files/src/models.ts#cover -->

```ts
cover: file({
	optional: true,
	accept: ['image/png'],
	maxSize: 5_000_000,
	// A stable URL, which a CDN may cache.
	public: true,
	// Computed once at upload, and read with the post.
	inline: {
		size: {
			run: ({ body }) => pngSize(body),
			schema: z.object({ width: z.int(), height: z.int() }).nullable(),
		},
	},
}),
```

Documentation: [Files](https://ultimabase.dev/docs/files). The full example, with its tests: [`examples/files`](https://github.com/MrEkinox/ultimabase/tree/main/examples/files).
