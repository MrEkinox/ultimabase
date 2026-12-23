// A file's media type (D-152, D-351): detected from its bytes, taken as
// declared only when they say none and the field accepts it, and whether a
// browser may show it inline or gets it as a download.
import { fileTypeFromBuffer } from 'file-type'
import { PublicError } from 'ultimabase'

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

/** `file-type`'s type, a TIFF whose directory is past the sample included. */
async function detectedOf(sample: Uint8Array): Promise<string | undefined> {
	const found = await fileTypeFromBuffer(sample)
	if (found !== undefined) return found.mime.split(';')[0]
	const magic = Buffer.from(sample.subarray(0, 4)).toString('latin1')
	return magic === 'II*\0' || magic === 'MM\0*' ? 'image/tiff' : undefined
}

/** The type a file is stored with, and whether it is served as a download. */
export async function typeOf(
	sample: Uint8Array,
	declared: string | undefined,
	accept: readonly string[] | undefined,
): Promise<{ readonly type: string; readonly attachment: boolean }> {
	const detected = await detectedOf(sample)
	if (
		detected !== undefined &&
		(accept === undefined || matches(accept, detected))
	) {
		return { type: detected, attachment: !shown(detected) }
	}
	const media = (declared ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
	// RFC 6838's grammar: anything else is no type (D-351).
	const type = mediaType.test(media) ? media : ''
	// XML's own types, SVG's say, are detected as XML only (D-482).
	const unsaid =
		detected === undefined ||
		(detected === 'application/xml' && type.endsWith('+xml'))
	// An undetected type is taken as declared only when accept lists it.
	if (unsaid && (accept?.includes(type) ?? true)) {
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
	const detected = await detectedOf(body)
	return detected !== type || !shown(type)
}
