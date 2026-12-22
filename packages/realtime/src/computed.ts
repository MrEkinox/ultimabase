// A live function (D-154): its run as the subscriber, with the reads it made,
// run again once a write may change one of them, after a quiet wait. Each new
// result is sent whole; one equal to the last is not. A wake during a run
// runs it once more after it, and an error closes it. A run that recorded an
// expiry runs again at that time (D-444).
import { isDeepStrictEqual } from 'node:util'
import type { Caller, ExposedFunction } from 'ultimabase'
import type { Recorded } from 'ultimabase/internal'
import { recording } from 'ultimabase/internal'
import type { Batch } from './changes.ts'
import type { LiveMessage } from './messages.ts'
import type { Owner, Readers } from './readers.ts'
import type { Loader } from './loader.ts'
import type { Built } from './settings.ts'
import { waitUntil } from './settings.ts'
import { anyStale, mayBeStale } from './stale.ts'
import type { Waited } from './tasks.ts'

/** A function's name, with its plugin's for a plugin's (D-113). */
export const ownerOf = (fn: ExposedFunction): string =>
	fn.plugin === undefined ? fn.name : `${fn.plugin}.${fn.name}`

/** How long a live function's wake waits for quiet, in milliseconds. */
export const debounce = 50

/** The longest a run waits after the first wake, however many follow. */
const longest = 1000

export type ComputedOptions = {
	/** The function's result for `caller`, shaped as its transport sends it. */
	readonly compute: (caller: Caller) => Promise<unknown>
	readonly send: (message: LiveMessage) => void
	/** How long a wake waits for quiet, in milliseconds. */
	readonly debounce: number
	/** Runs once an error closed it, after it sent so. */
	readonly onFail: () => void
	/** The index it is followed in, for its owner (D-256). */
	readonly readers: Readers
	readonly owner: Owner
}

type Seen = { readonly batch: Batch; readonly loader: Loader }
type Ran = Built<unknown> & { readonly caller: Caller }

export class Computed {
	readonly #options: ComputedOptions
	#caller: Caller
	/** What the last run read. */
	reads: readonly Recorded[] = []
	#revision = 0
	#last: unknown
	#first: number | undefined
	#timer: NodeJS.Timeout | undefined
	/** Runs it again once the last run's result stops holding (D-444). */
	#due: NodeJS.Timeout | undefined
	#running: Promise<void> | undefined
	#again = false
	/** The writes a flush brought while it ran, judged once it read. */
	#during: Seen[] = []
	#closed = false

	constructor(options: ComputedOptions, caller: Caller) {
		this.#options = options
		this.#caller = caller
		// Followed from now: a flush visits a first run as it visits any other.
		options.readers.followReads(options.owner, this, [])
	}

	/** Runs the function, a flush visiting it until it read. */
	async #ran(): Promise<Ran> {
		const caller = this.#caller
		const compute = async () => this.#options.compute(caller)
		const { readers } = this.#options
		const ran = await readers.during(this, async () => recording(compute))
		return { ...ran, caller }
	}

	/** Runs it a first time; an error is thrown, as a refused subscription. */
	async start(): Promise<void> {
		// Its connection closed while it waited for its turn (D-277).
		if (this.#closed) return
		return this.#rerun(async () => this.#kept(await this.#ran()))
	}

	/** Wakes it when a write in `batch` may change what it read. */
	apply(batch: Batch, loader: Loader, missed: boolean): Waited {
		if (this.#closed) return undefined
		if (missed) {
			this.#wake()
			return undefined
		}
		if (this.#running !== undefined) {
			this.#during.push({ batch, loader })
			return undefined
		}
		return mayBeStale(this.reads, batch)
			? this.#judge({ batch, loader })
			: undefined
	}

	async #judge({ batch, loader }: Seen): Promise<void> {
		if (await anyStale(this.reads, batch, loader)) this.#wake()
	}

	/** Runs it again at once as `caller`, whose rights changed. */
	async replan(caller: Caller): Promise<void> {
		this.#caller = caller
		return this.#rerun()
	}

	/** Sends the last result again, as after messages were dropped. */
	resend(): void {
		if (this.#closed) return
		this.#revision += 1
		const value = this.#last
		this.#options.send({ kind: 'value', revision: this.#revision, value })
	}

	close(): void {
		this.#closed = true
		clearTimeout(this.#timer)
		clearTimeout(this.#due)
		this.#timer = undefined
		this.#options.readers.forget(this)
	}

	#wake(): void {
		const now = Date.now()
		this.#first ??= now
		clearTimeout(this.#timer)
		const wait = Math.min(this.#options.debounce, this.#first + longest - now)
		this.#timer = setTimeout(
			() => {
				this.#rerun().catch(() => undefined)
			},
			Math.max(wait, 0),
		)
		this.#timer.unref()
	}

	async #rerun(run = async () => this.#run()): Promise<void> {
		clearTimeout(this.#timer)
		this.#timer = undefined
		this.#first = undefined
		if (this.#closed) return
		if (this.#running !== undefined) {
			this.#again = true
			return this.#running
		}
		this.#running = run()
		try {
			await this.#running
		} finally {
			this.#running = undefined
		}
		const during = this.#during
		this.#during = []
		if (!this.#again) {
			await Promise.all(during.map(async (each) => this.#judge(each)))
			return
		}
		this.#again = false
		return this.#rerun()
	}

	async #run(): Promise<void> {
		let ran: Ran
		try {
			ran = await this.#ran()
		} catch (error) {
			if (this.#closed) return
			this.close()
			this.#options.send({ kind: 'closed', error })
			return this.#options.onFail()
		}
		this.#kept(ran)
	}

	/** Runs it again at `expires`, the last run's, if it recorded one. */
	#expiring(expires: Date | undefined): void {
		clearTimeout(this.#due)
		const wait = waitUntil([expires])
		if (this.#closed || wait === undefined) return
		this.#due = setTimeout(() => this.#wake(), wait)
		this.#due.unref()
	}

	/**
	 * Keeps a run's reads and sends its result, unless the last was equal or
	 * its caller was built again meanwhile: it runs again as the new one.
	 */
	#kept(ran: Ran): void {
		if (this.#closed || ran.caller !== this.#caller) return
		this.reads = ran.reads
		const { readers, owner } = this.#options
		readers.followReads(owner, this, ran.reads)
		this.#expiring(ran.expires)
		if (this.#revision > 0 && isDeepStrictEqual(ran.result, this.#last)) {
			return
		}
		this.#last = ran.result
		this.#revision += 1
		const value = ran.result
		this.#options.send({ kind: 'value', revision: this.#revision, value })
	}
}
