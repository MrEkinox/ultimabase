// UUIDv7 ids (D-22, RFC 9562): a millisecond timestamp, then a 12-bit counter
// in `rand_a` so that ids made in the same millisecond still sort in order.

let lastTime = 0
let counter = 0
let stamp = ''

export function uuidv7(): string {
	const time = Math.max(Date.now(), lastTime + (counter === 0xfff ? 1 : 0))
	if (time > lastTime) {
		lastTime = time
		counter = 0
		const digits = time.toString(16).padStart(12, '0')
		stamp = `${digits.slice(0, 8)}-${digits.slice(8)}`
	} else {
		counter += 1
	}
	const count = counter.toString(16).padStart(3, '0')
	// A v4's last 62 bits are random as a v7's are, and Node draws them from a
	// block of entropy it keeps, where 16 bytes of our own each cost a native call.
	return `${stamp}-7${count}${crypto.randomUUID().slice(18)}`
}

const made = new WeakMap<object, string>()

/**
 * The id of the row a nested `create` makes from `data`: made once, so its
 * relation's field rule sees it before the row is planned (D-128).
 */
export function madeId(data: object): string {
	const id = made.get(data) ?? uuidv7()
	made.set(data, id)
	return id
}
