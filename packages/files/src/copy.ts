// `files.copy` (D-416): a new file for a field, from a file the caller may
// read, as an upload of its bytes would be. To a field that reads no body,
// the storage copies it, the bytes never passing through the server;
// otherwise they are read and run through the field's chain.
import { randomUUID } from 'node:crypto'
import type { Caller, Identity, QueryOptions } from 'ultimabase'
import { isMaster, PublicError } from 'ultimabase'
import { apart } from 'ultimabase/internal'
import type { Blob } from './lifecycle.ts'
import { typeOf } from './media.ts'
import { discarded, FilesBlob, M, pendingOf } from './model.ts'
import type { FileBody } from './storage.ts'
import type { Admitted } from './upload.ts'
import { admitted, allowed, buffers, sampled, written } from './upload.ts'
import { isRecord, runningOf } from './values.ts'

/** What `files.copy` takes besides the file. */
export interface CopyArgs extends QueryOptions {
	/** The field the copy is for: `Report.picture`. */
	readonly for: string
}

/** Whether a field's value, a file or a list, holds the file `id`. */
const holds = (value: unknown, id: string): boolean =>
	(Array.isArray(value) ? value : [value]).some(
		(item: unknown) => isRecord(item) && item['id'] === id,
	)

/**
 * Whether the caller reads the file: Master; the caller who may attach it
 * while it is pending; anyone who reads it in the row that holds it, by the
 * model's and the field's rules.
 */
async function readable(
	blob: Blob,
	caller: Caller,
	identity: Identity,
): Promise<boolean> {
	if (isMaster(caller)) return true
	const { state, uploadedBy, deleteAfter, attachedTo } = blob
	if (state === 'pending') {
		return (
			(deleteAfter?.getTime() ?? 0) > Date.now() &&
			(uploadedBy === null ||
				(caller.kind === 'user' && uploadedBy === caller.user.id))
		)
	}
	if (state !== 'attached' || attachedTo === null) return false
	const [model = '', field = ''] = blob.field.split('.')
	const id = attachedTo.slice(blob.field.length + 1)
	const queries = runningOf().queries.get(model)
	const where = { id }
	const select = { [field]: true }
	try {
		const row = await queries?.findUnique({ where, select }, { as: identity })
		return holds(row?.[field], blob.id)
	} catch (error) {
		// A rule's own refusal would tell that the file exists (D-416).
		if (error instanceof PublicError) return false
		throw error
	}
}

const notFound = (id: string) =>
	new PublicError('NOT_FOUND', `No file ${id} to copy.`)

/** The file `id`, or `NOT_FOUND` when it is none the caller reads. */
async function sourceOf(
	id: string,
	caller: Caller,
	identity: Identity,
): Promise<Blob> {
	const blob = await FilesBlob.findUnique({ where: { id } }, M)
	if (
		blob !== null &&
		blob.variantOf === null &&
		(await readable(blob, caller, identity))
	) {
		return blob
	}
	throw notFound(id)
}

/** A copy whose source another process purged meanwhile fails as missing. */
async function failed(source: Blob, error: unknown): Promise<never> {
	const now = await FilesBlob.findUnique({ where: { id: source.id } }, M)
	if (now === null || now.state === 'released') throw notFound(source.id)
	throw error
}

async function bodyOf(key: string): Promise<FileBody> {
	const body = await runningOf().storage.get(key)
	if (body === undefined) throw new Error('The file is not in the storage.')
	return body
}

/** The storage's own copy, its type first checked against the field's. */
async function copiedAs(
	source: Blob,
	ready: Admitted,
	target: string,
	identity: Identity,
): Promise<{ readonly id: string }> {
	const { storage } = runningOf()
	if (ready.accept !== undefined) {
		// Its first bytes only, typed as an upload types them.
		const { sample, body } = await sampled(await bodyOf(source.key))
		if (!(body instanceof Uint8Array)) await body.cancel()
		await typeOf(sample, source.type, ready.accept)
	}
	const prefix = ready.field.public === true ? 'public' : 'private'
	const { name, type, size } = source
	const key = `${prefix}/${randomUUID()}`
	const data = { ...pendingOf(target, identity), key, name, type, size }
	const row = await FilesBlob.create({ data }, { as: identity })
	try {
		await storage.copy(source.key, row.key)
		return { id: row.id }
	} catch (error) {
		await discarded(row.id, [row.key])
		throw error
	}
}

/**
 * Copies the file `id` for `args.for` and gives the new file's id, pending
 * until a write of that field takes it (D-416).
 */
export async function copy(
	id: string,
	args: CopyArgs,
): Promise<{ readonly id: string }> {
	return apart(async () => {
		const identity = args.as ?? { kind: 'anonymous' }
		const caller = await allowed(identity)
		const source = await sourceOf(id, caller, identity)
		const { name, type, size } = source
		const options = { for: args.for, name, type, as: identity }
		const ready = await admitted(caller, size, options)
		try {
			if (!buffers(ready.field)) {
				return await copiedAs(source, ready, args.for, identity)
			}
			return await written(ready, await bodyOf(source.key), size, options)
		} catch (error) {
			return failed(source, error)
		}
	})
}
