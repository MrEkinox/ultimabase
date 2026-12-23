# @ultimabase/files

## 1.4.0

### Patch Changes

- 1254d36: The packages accept the compatible versions of their dependencies (`"hono": "^4.13.28"`, where they asked for `4.13.28` alone): an application takes a security fix of `hono` or `ws` itself, with `yarn up -R hono` or `npm update hono`, without waiting for a release of UltimaBase. `pg` and `kysely` stay at the exact version `@ultimabase/postgres` is tested with.
- 684ab38: A `HEAD` request on a file of `diskFiles()` left the file open: anyone could
  use up the server's file descriptors. It is closed now.

  Also fixed:

  - `accept` takes the Ogg files recorded in Opus with `audio/ogg`, a TIFF of
    more than 4 KB with `image/tiff`, and an SVG that starts with an XML prolog
    with `image/svg+xml`, which is still served as a download.
  - One object the storage refuses to delete no longer stops the sweep of the
    files released after it.
  - `files.refresh` leaves no variant of a file whose row a transaction deletes
    meanwhile.
  - In the browser client, an upload aborted while it reads the answer rejects
    with the signal's reason, not `INTERNAL`; and an error `headers()` throws
    comes out as it is, not as `NETWORK`.
  - Signing the private URLs of `s3()` takes a fifth of the time.

- 684ab38: A write that replaces or deletes files answers at its commit; the storage deletes them in the background right after (D-501). It waited for the storage: 200 posts deleted one after the other, with a storage that answers in 20 ms, took 4.4 s, and take 0.15 s. `app.stop()` waits for the deletions under way. A test that reads the storage right after such a write now waits for it, as with `vi.waitFor`.
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [b9faac6]
- Updated dependencies [684ab38]
- Updated dependencies [1254d36]
- Updated dependencies [1254d36]
- Updated dependencies [684ab38]
- Updated dependencies [e32a551]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [00feecd]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [f224c8e]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [cfcf057]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
- Updated dependencies [684ab38]
  - ultimabase@1.4.0
  - @ultimabase/http@1.4.0

## 1.3.0

### Patch Changes

- Updated dependencies [6927cb2]
- Updated dependencies [581f209]
- Updated dependencies [581f209]
- Updated dependencies [9331864]
- Updated dependencies [581f209]
- Updated dependencies [472467d]
- Updated dependencies [dcfa03b]
- Updated dependencies [472467d]
- Updated dependencies [aad3eeb]
- Updated dependencies [472467d]
- Updated dependencies [581f209]
- Updated dependencies [527f6a2]
- Updated dependencies [3d11c36]
- Updated dependencies [581f209]
- Updated dependencies [581f209]
- Updated dependencies [581f209]
- Updated dependencies [472467d]
  - ultimabase@1.3.0
  - @ultimabase/http@1.3.0

## 1.2.0

### Patch Changes

- e725655: The npm page shows an example of the package, checked against the repository's examples, and npm lists its keywords. The `ultimabase` page shows the repository's README.
- Updated dependencies [e725655]
  - @ultimabase/http@1.2.0
  - ultimabase@1.2.0

## 1.1.0

### Minor Changes

- 7a25aab: A file field's `maxSize` and `accept` take a function of the caller, sync or async, and its new `check({ body, type, name, caller })` refuses a file once read, before anything is stored (D-402). A plan decides what a user uploads: `maxSize: async ({ caller }) => ((await isSubscribed(caller)) ? 50 * MB : 5 * MB)` refuses a free user's 50 MB before the body is read, and `check` refuses what the application decides, such as an animated image, with the `PublicError` it throws.
- df4ec4d: `files.copy(id, { for, as })` stores a new file for a field from a stored file the caller reads,
  pending until a write takes it, as an upload (D-416). The storage copies it when the field reads no
  body, and the server runs the field's `check`, `inline` and `variants` otherwise. A custom storage
  now implements `copy` and `get`. `files.refresh` reads a body with `storage.get`.
- afe749f: A file field's `transform` returns the file stored instead of the one sent: an image converted to
  WebP, a text with its line ends fixed. It runs once the upload passed `maxSize`, `accept` and
  `check`, which see the file sent, and before `inline` and `variants`, which see the stored one. The
  returned type is detected again from its bytes; a `PublicError` it throws refuses the upload.
  `files.copy` runs it toward a field that has one (D-420).

### Patch Changes

- f755851: A write that sets a file field reads the files with their variants in one round trip, and attaches them in one more: a `create` with a file sends 7 statements instead of 9 on PostgreSQL, 23 % faster.
- 853c4b0: An inline value whose schema has an id, as `.meta({ id: 'ImageSize' })` gives
  one, is typed in GraphQL and REST: `size: ImageSize` instead of `size: JSON`
  (#378). Two inline values of one field naming one id with different shapes now
  stop startup.
- 853c4b0: A `PublicError` with `LENGTH_REQUIRED`, `PAYLOAD_TOO_LARGE` or
  `UNSUPPORTED_MEDIA_TYPE` answers 411, 413 or 415 from any route, instead of
  400 (D-409, #360). A route that reads its own body throws them instead of
  mapping them by hand. The files plugin's upload route answers as before.
- Updated dependencies [4357de4]
- Updated dependencies [cdf3467]
- Updated dependencies [a3cccfd]
- Updated dependencies [251d2bd]
- Updated dependencies [251d2bd]
- Updated dependencies [3a9949f]
- Updated dependencies [3351dff]
- Updated dependencies [cbd484c]
- Updated dependencies [853c4b0]
- Updated dependencies [44fd95d]
- Updated dependencies [cdf3467]
- Updated dependencies [6d4666a]
- Updated dependencies [7e2d7d3]
- Updated dependencies [251d2bd]
- Updated dependencies [782d6e6]
  - @ultimabase/http@1.1.0
  - ultimabase@1.1.0

## 1.0.0

### Minor Changes

- 5253dde: `files.refresh('Post.cover', { as: master })` gives the files stored before a key was added to `inline` or `variants` that key: it runs only the missing functions on each body, stores the values and variants as an upload does, and writes the file again in its row without the model's hooks, keeping `updatedAt`, so live reads see it. It returns `{ refreshed, failed }`; a file whose body is gone or whose row changed meanwhile is in `failed`, and the next call takes it again.

### Patch Changes

- 4b2278d: A slow storage no longer holds the application's start: the sweep at startup runs without being
  awaited. One sweep runs at a time, and the stop waits for the one under way, so no sweep runs
  after the stop.
- 4b2278d: An upload inside a transaction that rolls back no longer leaves its objects in storage for good:
  its rows are written apart from that transaction, so the sweep deletes them within the hour.
- Updated dependencies [20aec1b]
- Updated dependencies [b2aa312]
- Updated dependencies [94145f9]
- Updated dependencies [8f82820]
- Updated dependencies [1b9515a]
- Updated dependencies [4b2278d]
- Updated dependencies [458361b]
- Updated dependencies [4c9e506]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [51f8f04]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [3099475]
- Updated dependencies [fd85be5]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
- Updated dependencies [1520a09]
- Updated dependencies [4b2278d]
- Updated dependencies [4b2278d]
  - ultimabase@1.0.0
  - @ultimabase/http@1.0.0

## 0.7.0

### Patch Changes

- 1f34e7a: A declared `Content-Type` that is no media type is stored as `application/octet-stream`.
- 1f34e7a: Deleting a row that holds no file no longer queries `FilesBlob`.
- 1f34e7a: `diskFiles()` deletes at start the temporary files a crash left, an hour old.
- 1f34e7a: Only images, audio, video and PDF are served inline. An SVG with an XML prolog, or an XHTML document, was detected as `application/xml` and served inline, so its script ran when the file was opened from S3; it is now served as a download, as every other type is.
- 1f34e7a: `files.check({ delete: true })` on `s3()` deletes only objects files wrote. It listed the whole bucket, so it deleted every other object in it, a backup next to the uploads included; `s3()` now lists only `public/` and `private/` keys.
- 1f34e7a: The sweep reads released files 500 at a time and deletes 16 objects at a time, so a sweep after a mass delete no longer sends every deletion at once. A refused deletion keeps only its own row: the rows of the objects deleted are deleted.
- 1f34e7a: A private file's URL is signed three times faster: the SigV4 signing key is derived once a day.
- 1f34e7a: An upload checks `access.upload` before anything else, and answers a refused caller 403 `The upload is refused.` whatever field it names. The rule ran once the body was read, so an anonymous caller had the server buffer up to `maxSize` of a field with variants, learned from 400 and 415 answers which fields exist, and got a 403 that named the internal `FilesBlob` model.
- 1f34e7a: An upload with variants writes two `FilesBlob` rows at most, and none when a variant or an inline value fails.
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
- Updated dependencies [1f34e7a]
  - ultimabase@0.7.0
  - @ultimabase/http@0.7.0

## 0.6.0

### Patch Changes

- a4e42fe: A file's `id` is an `ID` in GraphQL, as every id, and `{ type: 'string', format: 'uuid' }` in OpenAPI: it was a `String`. A client passing a file's id in a variable declares `$id: ID!`.
- f2d695a: `diskFiles()` reads an upload 1 MiB ahead and writes it 1 MiB at a time, so a 5 MB upload runs at 525 to 560 MB/s instead of 391 to 444 MB/s, and a 200 MB one at 1045 to 1100 MB/s instead of 771 to 856 MB/s.
- Updated dependencies [e97378e]
- Updated dependencies [778bbbc]
- Updated dependencies [2bccedd]
- Updated dependencies [f808da8]
- Updated dependencies [a47bbc4]
- Updated dependencies [7c20553]
- Updated dependencies [2f1baf1]
- Updated dependencies [945b1b3]
- Updated dependencies [4ff9d42]
- Updated dependencies [41b5dca]
- Updated dependencies [3d7f654]
- Updated dependencies [703ed93]
- Updated dependencies [76509c3]
- Updated dependencies [a6394ba]
- Updated dependencies [41b5dca]
- Updated dependencies [41b5dca]
- Updated dependencies [ce7e68f]
- Updated dependencies [d6ec5d4]
- Updated dependencies [0a6de4d]
- Updated dependencies [1644bb1]
- Updated dependencies [dfa430e]
- Updated dependencies [12edcfd]
- Updated dependencies [a479bca]
- Updated dependencies [0102aa8]
- Updated dependencies [7a8d0d8]
- Updated dependencies [e3d051f]
- Updated dependencies [6140b2b]
- Updated dependencies [0699e37]
  - ultimabase@0.6.0
  - @ultimabase/http@0.6.0

## 0.5.0

### Minor Changes

- afa0568: `@ultimabase/files/client` uploads files from a browser: `uploader({ url,
headers })` gives `upload(file, { for })`, which resolves to the id to write
  in a row, or `upload(files, { for })` for a list. A refused upload rejects
  with a `FileError` carrying the server's `code`, `message` and `details`. It
  imports nothing of the server, whose packages become optional peers.

### Patch Changes

- 95a0c1f: `s3({ publicUrl })` takes `undefined`, as the other options read from the
  environment do: `publicUrl: process.env['S3_PUBLIC_URL']` type-checks, and
  `undefined` keeps the storage's own URL.
- Updated dependencies [20e2cc5]
- Updated dependencies [efc5f10]
- Updated dependencies [fa67fd3]
- Updated dependencies [3646c66]
- Updated dependencies [9e34dc6]
- Updated dependencies [05cc9ce]
  - ultimabase@0.5.0
  - @ultimabase/http@0.5.0

## 0.4.0

### Minor Changes

- 7accc26: Each plugin declares the codes its errors carry in its types' `errors`, and `ultimabase` exports `ErrorCodeOf<typeof app>`: the kernel's codes and those of each plugin the application lists, for a client to type its messages against (D-206). A GraphQL document the schema refuses, as an unknown field, now carries `extensions.code: 'BAD_USER_INPUT'`, as REST's refused query.
- 1d37bc8: `diskFiles({ dir, secret })` stores the files in a directory, for one server with a persistent volume, and `memoryFiles()` now gives real URLs: the application serves both at `GET /files/<key>`, a private file at a signed URL, sandboxed and never sniffed (D-202).

### Patch Changes

- 1d7fda8: `ultimabase` exports `QueryOptions`, the `{ as }` every query, model command
  and `fn.run` take; auth, files and password use it instead of their own
  copies.
- 08e0dec: A private file's URL stays the same for 15 minutes: `s3()` signs it with the start of its 15-minute window and an expiry of 30 minutes, so a row read again, as a live read resends it, keeps its URLs (D-200).
- Updated dependencies [67d5152]
- Updated dependencies [9c6ca70]
- Updated dependencies [4c2d462]
- Updated dependencies [7accc26]
- Updated dependencies [783fc4b]
- Updated dependencies [f38d1fb]
- Updated dependencies [8dca2cf]
- Updated dependencies [4fba06b]
- Updated dependencies [4e1a966]
- Updated dependencies [6e7d759]
- Updated dependencies [e4c1252]
- Updated dependencies [11b7633]
- Updated dependencies [6f37f70]
- Updated dependencies [9b491fb]
- Updated dependencies [9b491fb]
- Updated dependencies [9cebf63]
- Updated dependencies [b65eb74]
- Updated dependencies [1354efd]
- Updated dependencies [b994e6e]
- Updated dependencies [fb807e1]
- Updated dependencies [69699b2]
- Updated dependencies [4b37376]
- Updated dependencies [d76e882]
- Updated dependencies [ebdf8a0]
- Updated dependencies [b5c22b0]
- Updated dependencies [1d7fda8]
- Updated dependencies [a778695]
- Updated dependencies [adafb1a]
- Updated dependencies [2afc370]
- Updated dependencies [e61e1c2]
- Updated dependencies [844627a]
- Updated dependencies [eb6dbbf]
- Updated dependencies [c9a8228]
- Updated dependencies [501c0cb]
- Updated dependencies [644a24f]
- Updated dependencies [efc4303]
- Updated dependencies [6c1cfe5]
  - ultimabase@0.4.0
  - @ultimabase/http@0.4.0

## 0.3.0

### Minor Changes

- 935c507: `filesPlugin({ maxSize })` is the largest file of every file field that sets no `maxSize`, 50 MB by default; a field's own `maxSize` may be larger or smaller (D-152).

### Patch Changes

- Updated dependencies [41cfff6]
- Updated dependencies [7530d07]
- Updated dependencies [6e8ebf6]
- Updated dependencies [760560a]
- Updated dependencies [21b52bc]
- Updated dependencies [134d951]
- Updated dependencies [1195207]
- Updated dependencies [bc4d6de]
- Updated dependencies [9cd2dd4]
- Updated dependencies [f33c16f]
- Updated dependencies [b06627c]
- Updated dependencies [8ce42f6]
- Updated dependencies [b1bc387]
- Updated dependencies [353c2bf]
- Updated dependencies [2eb7b9d]
- Updated dependencies [a7588c3]
- Updated dependencies [aaf123c]
- Updated dependencies [714d3bb]
  - ultimabase@0.3.0
  - @ultimabase/http@0.3.0

## 0.2.0

### Patch Changes

- Updated dependencies [2c3bf4e]
- Updated dependencies [fd1263e]
  - ultimabase@0.2.0
  - @ultimabase/http@0.2.0

## 0.1.2

### Patch Changes

- @ultimabase/http@0.1.2
  - ultimabase@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies
  - ultimabase@0.1.1
  - @ultimabase/http@0.1.1

## 0.1.0

### Minor Changes

- 0e885c4: The first release: the kernel, its adapters, transports and plugins, the testing helpers and the starter.

### Patch Changes

- Updated dependencies [0e885c4]
  - @ultimabase/http@0.1.0
  - ultimabase@0.1.0
