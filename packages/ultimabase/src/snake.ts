// A model's or field's name in snake case, the stored name a `dbName` does
// not give (D-63), for the kernel's copies (D-411) and PostgreSQL alike.

/** A schema's few names, each asked of every statement. */
const snakes = new Map<string, string>()

/** `StaffMember` as `staff_member`. */
export function snake(name: string): string {
	const known = snakes.get(name)
	if (known !== undefined) return known
	const made = name
		.replaceAll(/([a-z0-9])([A-Z])/g, '$1_$2')
		.replaceAll(/([A-Z])([A-Z][a-z])/g, '$1_$2')
		.toLowerCase()
	snakes.set(name, made)
	return made
}
