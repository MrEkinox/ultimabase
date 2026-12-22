// Copies of the values a hook may change in place (D-429).

/**
 * A copy of what a hook may change in place: a date, a list, a json object.
 * A frozen value or a class's, as a plugin's, stays the plugin's (D-429).
 */
export function copied(value: unknown): unknown {
	if (typeof value !== 'object' || value === null) return value
	if (Object.isFrozen(value)) return value
	if (value instanceof Date) return new Date(value)
	if (Array.isArray(value)) return value.map(copied)
	if (Object.getPrototypeOf(value) !== Object.prototype) return value
	return entriesCopied(value)
}

/** The copy of an object, each of its values copied. */
export const entriesCopied = (value: object): { [key: string]: unknown } =>
	Object.fromEntries(
		Object.entries(value).map(([k, v]): [string, unknown] => [k, copied(v)]),
	)
