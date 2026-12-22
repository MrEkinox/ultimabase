// A model's files through its writes (D-152): ids resolved to files before
// the write, files attached and released in its transaction, released
// objects deleted after its commit, and the sweep for what a crash left.
import type { Caller } from 'ultimabase'
import { isMaster, PublicError } from 'ultimabase'
import type { FileOptions } from './field.ts'
import { keysOf } from './field.ts'
import { FilesBlob, M } from './model.ts'
import { pooled } from './storage.ts'
import type { FileValue, StoredFile, StoredVariant } from './values.ts'
import { fileValue, isFile, Pending, runningOf, storedFile } from './values.ts'

export type Blob = typeof FilesBlob extends {
	findMany(...args: never[]): Promise<(infer R)[]>
}
	? R
	: never
type BlobWhere = NonNullable<Parameters<typeof FilesBlob.findMany>[0]>['where']

/** What a hook gives of the write. */
interface Facts {
	readonly name: string
	readonly caller: Caller
	readonly record: object
}

const fieldsOf = (model: string): ReadonlyMap<string, FileOptions> =>
	runningOf().fields.get(model) ?? new Map<string, FileOptions>()

const invalid = (field: string, message: string): PublicError =>
	new PublicError('VALIDATION_FAILED', 'Invalid data.', {
		details: { issues: [{ path: [field], message }] },
	})

/** The files a field's value holds. */
function heldOf(value: unknown): readonly FileValue[] {
	const items: readonly unknown[] = Array.isArray(value) ? value : [value]
	return items.filter(isFile)
}

const idsOf = (record: object, field: string): readonly string[] =>
	heldOf(Reflect.get(record, field)).map(({ id }) => id)

const idOf = (record: object): string => String(Reflect.get(record, 'id'))

/** What the copy of a file reads of a blob, a variant's included. */
type Copied = Pick<Blob, 'id' | 'key' | 'name' | 'type' | 'size' | 'inline'>
type Made = Pick<Blob, 'variantOf' | 'name' | 'key' | 'type' | 'size'>

/**
 * The copy a row stores of a blob, with its variants among `made`: what
 * attaching it writes, and what `files.refresh` writes again (D-366).
 */
export function blobCopy(blob: Copied, made: readonly Made[]): StoredFile {
	const variants: { [key: string]: StoredVariant } = {}
	for (const { variantOf, name, key, type, size } of made) {
		if (variantOf === blob.id) variants[name] = { key, type, size }
	}
	const { id, key, name, type, size, inline } = blob
	const copy = { id, key, name, type, size, inline: inline ?? {}, variants }
	return storedFile(copy, 'FilesBlob')
}

/** Whether `caller` may attach a pending blob: its uploader, or Master. */
function usable(blob: Blob, target: string, caller: Caller): boolean {
	const { state, field, variantOf, deleteAfter, uploadedBy } = blob
	return (
		state === 'pending' &&
		field === target &&
		variantOf === null &&
		deleteAfter !== null &&
		deleteAfter.getTime() > Date.now() &&
		(isMaster(caller) ||
			uploadedBy === null ||
			(caller.kind === 'user' && uploadedBy === caller.user.id))
	)
}

/** The pending files of `ids`, each one the caller may attach to `target`. */
async function pendingFiles(
	target: string,
	options: FileOptions,
	ids: readonly string[],
	caller: Caller,
): Promise<ReadonlyMap<string, FileValue>> {
	if (ids.length === 0) return new Map()
	const field = target.slice(target.indexOf('.') + 1)
	// The files and their variants, in one read.
	const where = { OR: [{ id: { in: ids } }, { variantOf: { in: ids } }] }
	const read = await FilesBlob.findMany({ where }, M)
	const blobs = read.filter(({ id }) => ids.includes(id))
	const missing = ids.find(
		(id) =>
			!blobs.some((blob) => blob.id === id && usable(blob, target, caller)),
	)
	if (missing !== undefined) {
		throw invalid(field, `${missing} is not a file uploaded for ${target}.`)
	}
	const keys = keysOf(options)
	return new Map(
		blobs.map(
			(blob) => [blob.id, fileValue(blobCopy(blob, read), keys)] as const,
		),
	)
}

/** A field's files after a write's operation on the ones it holds. */
async function filesOf(
	target: string,
	options: FileOptions,
	pending: Pending,
	held: readonly FileValue[],
	caller: Caller,
): Promise<readonly FileValue[]> {
	const { operation, ids } = pending
	const holds = new Map(held.map((file) => [file.id, file]))
	if (operation === 'remove') return held.filter(({ id }) => !ids.includes(id))
	const field = target.slice(target.indexOf('.') + 1)
	const taken = ids.find((id) => holds.has(id))
	if (operation === 'push' && taken !== undefined) {
		throw invalid(field, `The list holds ${taken} already.`)
	}
	const given =
		operation === 'pushUnique'
			? [...new Set(ids)].filter((id) => !holds.has(id))
			: ids
	const fresh = given.filter((id) => !holds.has(id))
	const found = await pendingFiles(target, options, fresh, caller)
	const listed = given.flatMap((id) => {
		const file = holds.get(id) ?? found.get(id)
		return file === undefined ? [] : [file]
	})
	return operation === 'set' ? listed : [...held, ...listed]
}

/**
 * `beforeCreate` and `beforeUpdate`: each file field's ids become its
 * files, computed on the row the update locked.
 */
export async function resolve(facts: {
	readonly name: string
	readonly caller: Caller
	readonly data: object
	readonly record?: object
}): Promise<void> {
	const { name, caller, data, record } = facts
	for (const [field, options] of fieldsOf(name)) {
		const value: unknown = Reflect.get(data, field)
		if (!(value instanceof Pending)) continue
		const held = record === undefined ? [] : heldOf(Reflect.get(record, field))
		const target = `${name}.${field}`
		const files = await filesOf(target, options, value, held, caller)
		Reflect.set(data, field, options.list === true ? files : files[0])
	}
}

const attached = (name: string, field: string, record: object): string =>
	`${name}.${field}:${idOf(record)}`

/**
 * `afterCreate` and `afterUpdate`: the files the row gained are attached,
 * with their variants, and the ones it lost released.
 */
export async function attach(
	facts: Facts & { readonly previous?: object },
): Promise<void> {
	const { name, record, previous } = facts
	for (const field of fieldsOf(name).keys()) {
		const now = idsOf(record, field)
		const before = previous === undefined ? [] : idsOf(previous, field)
		const gained = now.filter((id) => !before.includes(id))
		const lost = before.filter((id) => !now.includes(id))
		const attachedTo = attached(name, field, record)
		const data = { state: 'attached', attachedTo, deleteAfter: null }
		if (gained.length > 0) {
			// The files and their variants, in one write: a file the sweep
			// released, or another row attached, since fails the transaction.
			const ids = { in: gained }
			const file = {
				id: ids,
				state: 'pending',
				deleteAfter: { gt: new Date() },
			}
			const where = { OR: [file, { variantOf: ids }] }
			const select = { variantOf: true }
			const rows = await FilesBlob.updateManyAndReturn(
				{ where, data, select },
				M,
			)
			const count = rows.filter(({ variantOf }) => variantOf === null).length
			if (count !== gained.length) {
				throw invalid(field, 'A file expired or was attached elsewhere.')
			}
		}
		if (lost.length > 0) {
			const where = { OR: [{ id: { in: lost } }, { variantOf: { in: lost } }] }
			await FilesBlob.updateMany({ where, data: { state: 'released' } }, M)
		}
	}
}

const heldBy = (name: string, record: object): NonNullable<BlobWhere> => ({
	attachedTo: {
		in: [...fieldsOf(name).keys()].map((field) =>
			attached(name, field, record),
		),
	},
})

/** Whether a row holds a file: one that holds none reads no blob (D-351). */
const holdsFiles = (name: string, record: object): boolean =>
	[...fieldsOf(name).keys()].some((field) => idsOf(record, field).length > 0)

/** `afterDelete`: every file of the row, released. */
export async function release({ name, record }: Facts): Promise<void> {
	if (!holdsFiles(name, record)) return
	const where = heldBy(name, record)
	await FilesBlob.updateMany({ where, data: { state: 'released' } }, M)
}

/** Released rows read at once, and objects deleted at a time (D-351). */
const pageSize = 500
const width = 16

/**
 * Deletes the released blobs `where` names, a page at a time: their objects,
 * then the rows of the objects deleted. A refused deletion keeps its row,
 * which the next sweep runs again; a page's worth of them ends the purge
 * (D-482).
 */
async function purge(where: NonNullable<BlobWhere>): Promise<void> {
	const { storage, logger } = runningOf()
	const kept: string[] = []
	try {
		let refused: PromiseRejectedResult | undefined
		for (let full = true; full && kept.length < pageSize;) {
			const blobs = await FilesBlob.findMany(
				{
					where: { AND: [where, { state: 'released', id: { notIn: kept } }] },
					select: { id: true, key: true },
					take: pageSize,
				},
				M,
			)
			const gone: string[] = []
			const deleted = await pooled(blobs, width, async ({ id, key }) => {
				await storage.delete(key)
				gone.push(id)
			})
			if (gone.length > 0) {
				await FilesBlob.deleteMany({ where: { id: { in: gone } } }, M)
			}
			refused ??= deleted.find((result) => result.status === 'rejected')
			kept.push(...blobs.map(({ id }) => id).filter((id) => !gone.includes(id)))
			full = blobs.length === pageSize
		}
		if (refused !== undefined) throw refused.reason
	} catch (error) {
		logger.warn({ err: error }, 'Released files were not deleted yet.')
	}
}

// What commits released and the purge under way has not taken yet (D-501).
const waiting: NonNullable<BlobWhere>[] = []
let purging: Promise<void> | undefined

/** Purges what `where` names, once the write has answered. */
function purgeLater(where: NonNullable<BlobWhere>): void {
	waiting.push(where)
	purging ??= (async () => {
		await Promise.resolve()
		while (waiting.length > 0) {
			await purge({ OR: waiting.splice(0, pageSize) })
		}
		purging = undefined
	})()
}

/** Ends with the purge under way, which the stop waits for. */
export const purged = async (): Promise<void> => purging

/** `afterUpdateCommit`: the objects of the files the row lost, deleted. */
export async function deleteLost(
	facts: Facts & { readonly previous: object },
): Promise<void> {
	const { name, record, previous } = facts
	const lost = [...fieldsOf(name).keys()].flatMap((field) => {
		const now = idsOf(record, field)
		return idsOf(previous, field).filter((id) => !now.includes(id))
	})
	if (lost.length === 0) return
	purgeLater({ OR: [{ id: { in: lost } }, { variantOf: { in: lost } }] })
}

/** `afterDeleteCommit`: the objects of a deleted row's files, deleted. */
export async function deleteHeld({ name, record }: Facts): Promise<void> {
	if (holdsFiles(name, record)) purgeLater(heldBy(name, record))
}

/**
 * The sweep: expired pending blobs are released, so no write attaches them,
 * then every released blob is deleted, what a crash left included.
 */
export async function sweep(): Promise<void> {
	const where = { state: 'pending', deleteAfter: { lt: new Date() } }
	await FilesBlob.updateMany({ where, data: { state: 'released' } }, M)
	await purge({})
}

/** What `files.check` found. */
export interface Checked {
	/** Objects without a row, deleted with `delete: true`. */
	readonly objects: readonly string[]
	/** Rows whose object is missing: an upload under way, or a lost object. */
	readonly rows: readonly string[]
}

/** Compares the storage's keys with `FilesBlob`. */
export async function check(options?: {
	readonly delete?: boolean
}): Promise<Checked> {
	const { storage } = runningOf()
	// The keys first: an upload inserts its row before its object, so an
	// object listed without a row is never one under way.
	const keys = await storage.keys()
	const blobs = await FilesBlob.findMany({ select: { key: true } }, M)
	const held = new Set(blobs.map(({ key }) => key))
	const stored = new Set(keys)
	const objects = keys.filter((key) => !held.has(key))
	const rows = blobs.map(({ key }) => key).filter((key) => !stored.has(key))
	if (options?.delete === true) {
		const deleted = await pooled(objects, width, (key) => storage.delete(key))
		const failed = deleted.find((result) => result.status === 'rejected')
		if (failed !== undefined) throw failed.reason
	}
	return { objects, rows }
}
