// `transform` (D-420): the file a field stores instead of the one sent, made
// once the upload passed `maxSize`, `accept` and `check`, and before its
// inline values and variants. Its type is detected again, so a transform
// stores no type its field refuses; a mistake of it is a server error.
import type { FileInput, Transform } from './field.ts'
import { typeOf } from './media.ts'
import { isRecord } from './values.ts'

const isFile = (value: unknown): value is FileInput =>
	isRecord(value) &&
	value['body'] instanceof Uint8Array &&
	typeof value['type'] === 'string' &&
	typeof value['name'] === 'string' &&
	value['name'] !== ''

/** The file `transform` makes of `file`, and whether it is a download. */
export async function transformed(
	target: string,
	transform: Transform,
	file: FileInput,
	accept: readonly string[] | undefined,
): Promise<{ readonly file: FileInput; readonly attachment: boolean }> {
	// A PublicError it throws refuses the upload, as check's does.
	const given: unknown = await transform(file)
	if (!isFile(given)) {
		throw new TypeError(`${target}'s transform gave no { body, type, name }.`)
	}
	const { body, type, name } = given
	let detected: Awaited<ReturnType<typeof typeOf>>
	try {
		detected = await typeOf(body, type, accept)
	} catch (error) {
		// typeOf refuses with an uploader's error; here the mistake is the app's.
		const reason = String(Reflect.get(Object(error), 'message'))
		const message = `${target}'s transform gave a file it refuses: ${reason}`
		throw new TypeError(message, { cause: error })
	}
	if (detected.type !== type) {
		throw new TypeError(
			`${target}'s transform gave ${type}, whose bytes are ${detected.type}.`,
		)
	}
	return { file: { body, type, name }, attachment: detected.attachment }
}
