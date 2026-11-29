// An upload (D-152): its caller, its field, its size and its type checked,
// by the field's rules of that caller (D-402), its pending `FilesBlob` row
// inserted as its caller, then its object stored. When it fails, its objects
// and its rows are deleted.
import { randomUUID } from 'node:crypto'
import { fileTypeFromBuffer } from 'file-type'
import type { Caller, Identity, JsonValue, QueryOptions } from 'ultimabase'
import { isMaster, PublicError } from 'ultimabase'
import { apart, completedCaller } from 'ultimabase/internal'
import type { FileInput, FileOptions, Inline } from './field.ts'
import { isAccept, isByteCount, keysOf } from './field.ts'
import { bytesOf } from './memory.ts'
import { discarded, FilesBlob, M, pendingOf } from './model.ts'
import type { FileBody } from './storage.ts'
import { settled } from './storage.ts'
import type { Keys } from './values.ts'
import { runningOf } from './values.ts'

/** What an upload says of its file. */
export interface UploadOptions extends QueryOptions {
	/** The field the file is for: `Post.cover`. */
	readonly for: string
	readonly name: string
	/** The declared `Content-Type`, read only when the bytes say none. */
	readonly type?: string | undefined
}

/** How many first bytes the type is read from, as `file-type` reads them. */
const sampleSize = 4100
/** An inline value's JSON, at most. */
const inlineSize = 2048

const invalid = (path: string, message: string): PublicError =>
	new PublicError('VALIDATION_FAILED', 'Invalid upload.', {
		details: { issues: [{ path: [path], message }] },
	})

export function fieldOf(target: string): FileOptions {
	const [model = '', field = ''] = target.split('.')
	const options = runningOf().fields.get(model)?.get(field)
	if (options === undefined) {
		const message =
			target === ''
				? 'Expected a file field: Model.field.'
				: `${target} is not a file field.`
		throw invalid('for', message)
	}
	return options
}

function concat(chunks: readonly Uint8Array[], length: number): Uint8Array {
	const bytes = new Uint8Array(length)
	let at = 0
	for (const chunk of chunks) {
		bytes.set(chunk, at)
		at += chunk.length
	}
	return bytes
}

/** The first bytes of a body, and the body to store, whole again. */
export async function sampled(
	body: FileBody,
): Promise<{ readonly sample: Uint8Array; readonly body: FileBody }> {
	if (body instanceof Uint8Array) return { sample: body, body }
	const reader = body.getReader()
	const chunks: Uint8Array[] = []
	let length = 0
	while (length < sampleSize) {
		const { done, value } = await reader.read()
		if (done) {
			const whole = concat(chunks, length)
			return { sample: whole, body: whole }
		}
		chunks.push(value)
		length += value.length
	}
	const sample = concat(chunks, length)
	const rest = new ReadableStream<Uint8Array>({
		start: (controller) => {
			controller.enqueue(sample)
		},
		pull: async (controller) => {
			const { done, value } = await reader.read()
			if (done) controller.close()
			else controller.enqueue(value)
		},
		cancel: (reason) => reader.cancel(reason),
	})
	return { sample, body: rest }
}

const matches = (accept: readonly string[], type: string): boolean =>
	accept.some((pattern) =>
		pattern.endsWith('/*')
			? type.startsWith(pattern.slice(0, -1))
			: pattern === type,
	)

/**
 * Whether a browser may show a detected type inline: an image, audio, video
 * or a PDF. Anything else, XML that holds SVG or XHTML included, runs its
 * scripts or does nothing inline, so it is a download (D-351). `file-type`
 * detects no SVG today; one it detects later stays a download.
 */
export const shown = (type: string): boolean =>
	/^(?:image\/(?!svg)|audio\/|video\/|application\/pdf$)/u.test(type)

/** A media type: two names of 127 characters at most, RFC 6838's. */
const mediaType = /^[a-z\d][\w!#$&^.+-]{0,126}\/[a-z\d][\w!#$&^.+-]{0,126}$/u

/** The type a file is stored with, and whether it is served as a download. */
export async function typeOf(
	sample: Uint8Array,
	declared: string | undefined,
	accept: readonly string[] | undefined,
): Promise<{ readonly type: string; readonly attachment: boolean }> {
	const detected = (await fileTypeFromBuffer(sample))?.mime
	if (
		detected !== undefined &&
		(accept === undefined || matches(accept, detected))
	) {
		return { type: detected, attachment: !shown(detected) }
	}
	const media = (declared ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
	// RFC 6838's grammar: anything else is no type (D-351).
	const type = mediaType.test(media) ? media : ''
	// An undetected type is taken as declared only when accept lists it.
	if (detected === undefined && (accept?.includes(type) ?? true)) {
		const known = type === '' ? 'application/octet-stream' : type
		return { type: known, attachment: true }
	}
	throw new PublicError(
		'UNSUPPORTED_MEDIA_TYPE',
		`${detected ?? (type === '' ? 'An undetected type' : type)} is not accepted.`,
	)
}

/** A variant's own type, served as a download unless its bytes say it, shown. */
export async function attachmentOf(
	body: Uint8Array,
	type: string,
): Promise<boolean> {
	const detected = (await fileTypeFromBuffer(body))?.mime
	return detected !== type || !shown(type)
}

async function inlineValue(
	key: string,
	given: Inline,
	file: FileInput,
): Promise<JsonValue> {
	const run = typeof given === 'function' ? given : given.run
	let value: unknown = await run(file)
	if (typeof given !== 'function') {
		const result = await given.schema['~standard'].validate(value)
		if (result.issues !== undefined) {
			throw new TypeError(`The inline ${key} does not match its schema.`)
		}
		value = result.value
	}
	const json = JSON.stringify(value)
	if (
		json === undefined ||
		new TextEncoder().encode(json).length > inlineSize
	) {
		throw new TypeError(`The inline ${key} is not JSON of 2 KB at most.`)
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse gives JSON.
	return JSON.parse(json) as JsonValue
}

/**
 * Refuses a caller `access.upload` refuses before a byte is read, and before
 * its field is checked, so a refusal names no model or field (D-351).
 */
export async function allowed(identity: Identity): Promise<Caller> {
	const caller = await completedCaller(identity)
	if (isMaster(caller)) return caller
	const { upload: rule, logger } = runningOf()
	if (rule({ caller })) return caller
	const callerId = caller.kind === 'user' ? caller.user.id : null
	logger.warn({ callerId }, 'An upload was refused.')
	throw new PublicError('ACCESS_DENIED', 'The upload is refused.')
}

/**
 * The field's size and types for this caller, computed before a byte of the
 * body is read (D-402).
 */
async function rulesOf(
	target: string,
	field: FileOptions,
	caller: Caller,
	appMaxSize: number,
): Promise<{
	readonly maxSize: number
	readonly accept: readonly string[] | undefined
}> {
	const { maxSize = appMaxSize, accept } = field
	const size =
		typeof maxSize === 'function' ? await maxSize({ caller }) : maxSize
	if (!isByteCount(size)) {
		throw new TypeError(`${target}'s maxSize gave no number of bytes.`)
	}
	const types = typeof accept === 'function' ? await accept({ caller }) : accept
	if (types !== undefined && !isAccept(types)) {
		throw new TypeError(`${target}'s accept gave no list of MIME types.`)
	}
	return { maxSize: size, accept: types }
}

/**
 * What a buffered upload made: its inline values and its variants, those
 * `wanted` names, all by default; `files.refresh` wants the missing (D-366).
 */
export async function madeOf(
	options: FileOptions,
	file: FileInput,
	wanted: Keys = keysOf(options),
): Promise<{
	readonly inline: { readonly [key: string]: JsonValue }
	readonly variants: readonly (readonly [string, Uint8Array, string])[]
}> {
	const inline = Object.entries(options.inline ?? {})
		.filter(([key]) => wanted.inline.includes(key))
		.map(
			async ([key, given]) =>
				[key, await inlineValue(key, given, file)] as const,
		)
	const variants = Object.entries(options.variants ?? {})
		.filter(([key]) => wanted.variants.includes(key))
		.map(async ([key, variant]) => {
			const { body, type } = await variant(file)
			return [key, body, type] as const
		})
	const [values, made] = await Promise.all([
		Promise.all(inline),
		Promise.all(variants),
	])
	return { inline: Object.fromEntries(values), variants: made }
}

/**
 * Stores a file for `options.for`, as `POST /files` does, and gives its id,
 * which a write of that field takes. `size` is the body's length in bytes.
 * Its rows are written apart from the open transaction: when that one rolls
 * back, they stay pending, so the sweep deletes the objects (D-400).
 */
export async function upload(
	body: FileBody,
	size: number,
	options: UploadOptions,
): Promise<{ readonly id: string }> {
	return apart(async () => stored(body, size, options))
}

async function stored(
	body: FileBody,
	size: number,
	options: UploadOptions,
): Promise<{ readonly id: string }> {
	const caller = await allowed(options.as ?? { kind: 'anonymous' })
	return written(await admitted(caller, size, options), body, size, options)
}

/** An upload its caller and its size passed, before a byte is read. */
export interface Admitted {
	readonly caller: Caller
	readonly field: FileOptions
	readonly accept: readonly string[] | undefined
}

/** The field's rules of an allowed caller, the size checked against them. */
export async function admitted(
	caller: Caller,
	size: number,
	options: UploadOptions,
): Promise<Admitted> {
	const field = fieldOf(options.for)
	if (options.name === '') throw invalid('name', 'Expected a file name.')
	const { maxSize: appMaxSize } = runningOf()
	const rules = await rulesOf(options.for, field, caller, appMaxSize)
	const { maxSize } = rules
	if (size > maxSize) {
		throw new PublicError(
			'PAYLOAD_TOO_LARGE',
			`The file is over ${maxSize} bytes.`,
		)
	}
	return { caller, field, accept: rules.accept }
}

/** Whether a field reads a file's whole body before storing it. */
export const buffers = (field: FileOptions): boolean =>
	field.inline !== undefined ||
	field.variants !== undefined ||
	field.check !== undefined

/** Stores an admitted file: its type checked, its values made, its rows. */
export async function written(
	ready: Admitted,
	body: FileBody,
	size: number,
	options: UploadOptions,
): Promise<{ readonly id: string }> {
	const { caller, field } = ready
	const { name, as: identity = { kind: 'anonymous' } } = options
	const { storage } = runningOf()
	const buffered = buffers(field)
	const read = buffered
		? { sample: await bytesOf(body), body: undefined }
		: await sampled(body)
	const bytes = read.sample
	const { type, attachment } = await typeOf(bytes, options.type, ready.accept)
	if (buffered && bytes.length !== size) {
		throw invalid('size', `The file has ${bytes.length} bytes, not ${size}.`)
	}
	await field.check?.({ body: bytes, type, name, caller })
	// Made before the rows, so an upload writes its row, then its variants'.
	const made = buffered
		? await madeOf(field, { body: bytes, type, name })
		: undefined
	const prefix = field.public === true ? 'public' : 'private'
	const keyOf = () => `${prefix}/${randomUUID()}`
	const blob = pendingOf(options.for, identity)
	const main = await FilesBlob.create(
		{
			data: {
				...blob,
				key: keyOf(),
				name,
				type,
				size,
				inline: made?.inline ?? null,
			},
		},
		{ as: identity },
	)
	const variants = (made?.variants ?? []).map(
		([key, variantBody, variantType]) => ({
			row: {
				...blob,
				key: keyOf(),
				name: key,
				type: variantType,
				size: variantBody.length,
				variantOf: main.id,
			},
			body: variantBody,
		}),
	)
	try {
		if (read.body !== undefined) {
			await storage.put(main.key, read.body, { type, size, attachment })
			return { id: main.id }
		}
		await FilesBlob.createMany({ data: variants.map(({ row }) => row) }, M)
		await settled([
			storage.put(main.key, bytes, { type, size, attachment }),
			...variants.map(async ({ row, body: variantBody }) =>
				storage.put(row.key, variantBody, {
					type: row.type,
					size: row.size,
					attachment: await attachmentOf(variantBody, row.type),
				}),
			),
		])
		return { id: main.id }
	} catch (error) {
		await discarded(main.id, [main.key, ...variants.map(({ row }) => row.key)])
		throw error
	}
}
