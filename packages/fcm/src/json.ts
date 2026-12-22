// What Google and the environment send, read without trusting its shape.
export type Record_ = Readonly<Record<string, unknown>>

export const isRecord = (value: unknown): value is Record_ =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

/** `text` as JSON, or `undefined` when it is none. */
export function parsed(text: string): unknown {
	try {
		return JSON.parse(text)
	} catch {
		return undefined
	}
}

/** The value at `path`, or `undefined`. */
export const at = (value: unknown, ...path: readonly string[]): unknown =>
	path.reduce<unknown>(
		(held, key) => (isRecord(held) ? held[key] : undefined),
		value,
	)
