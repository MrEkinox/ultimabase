// `filesPlugin({ storage, access, maxSize })` (D-152): the plugin of the `file` field
// type, which runs its hooks on every model holding a file field, owns
// `FilesBlob`, sweeps what a crash left and serves `POST /files`.
import type { Http } from '@ultimabase/http'
import { httpPlugin } from '@ultimabase/http'
import type {
	CallerRule,
	ExposedModel,
	Logger,
	PluginOf,
	PluginTypes,
	QueryOptions,
} from 'ultimabase'
import { definePlugin } from 'ultimabase'
import manifest from '../package.json' with { type: 'json' }
import type { FileOptions } from './field.ts'
import { defaultMaxSize, isByteCount } from './field.ts'
import type { Checked } from './lifecycle.ts'
import {
	attach,
	check,
	deleteHeld,
	deleteLost,
	purged,
	release,
	resolve,
	sweep,
} from './lifecycle.ts'
import type { CopyArgs } from './copy.ts'
import { copy } from './copy.ts'
import { FilesBlob } from './model.ts'
import type { FileBody, FileStorage } from './storage.ts'
import type { Refreshed } from './refresh.ts'
import { refresh } from './refresh.ts'
import { served, uploads } from './routes.ts'
import { upload } from './upload.ts'
import { useRunning } from './values.ts'

/** What `filesPlugin` takes (D-152). */
export interface FilesOptions {
	readonly storage: FileStorage
	/** The largest file of a field that sets no `maxSize`: 50 MB by default. */
	readonly maxSize?: number
	readonly access?: {
		/** A signed-in user by default; Master always may. */
		readonly upload?: CallerRule
	}
}

/** The files plugin's types (D-57). */
export interface Files extends PluginTypes {
	readonly name: 'files'
	readonly appOptions: FilesOptions
	readonly requires: Http
	readonly errors:
		| 'FORBIDDEN'
		| 'LENGTH_REQUIRED'
		| 'PAYLOAD_TOO_LARGE'
		| 'UNSUPPORTED_MEDIA_TYPE'
}

/** Ten minutes, between two sweeps. */
const sweepEvery = 10 * 60 * 1000

/** Each model's file fields, with the options `file()` checked. */
function fieldsOf(
	models: readonly ExposedModel[],
): ReadonlyMap<string, ReadonlyMap<string, FileOptions>> {
	const fields = new Map<string, ReadonlyMap<string, FileOptions>>()
	for (const model of models) {
		const own = Object.entries(model.fieldTypes).flatMap(([field, type]) =>
			type.plugin === 'files'
				? [[field, type.options as FileOptions] as const]
				: [],
		)
		if (own.length > 0) fields.set(model.schema.name, new Map(own))
	}
	return fields
}

const signedIn: CallerRule = ({ caller }) => caller.kind === 'user'

// The sweep's timer, and the sweep under way, while the application runs.
let timer: NodeJS.Timeout | undefined
let sweeping: Promise<void> | undefined

/**
 * Sweeps unless a sweep is under way; a failed sweep is logged. The start
 * does not wait for it, so a slow storage holds no start; the stop does.
 */
function swept(logger: Logger): void {
	sweeping ??= sweep()
		.catch((error: unknown) => {
			logger.warn({ err: error }, 'The files sweep failed.')
		})
		.finally(() => {
			sweeping = undefined
		})
}

const definition = definePlugin<Files>({
	name: 'files',
	manifest,
	requires: { http: httpPlugin },
	models: [FilesBlob],
	api: ({ plugins, options }) => {
		plugins.http.mount(uploads(), { bodyLimit: false })
		// A storage the application serves gets its route (D-202).
		const serve = options.storage.serve?.bind(options.storage)
		if (serve !== undefined) plugins.http.mount(served(serve))
	},
	hooks: {
		beforeCreate: (facts) => resolve(facts),
		beforeUpdate: (facts) => resolve(facts),
		afterCreate: (facts) => attach(facts),
		afterUpdate: (facts) => attach(facts),
		afterDelete: (facts) => release(facts),
		afterUpdateCommit: (facts) => deleteLost(facts),
		afterDeleteCommit: (facts) => deleteHeld(facts),
	},
	start: async ({ options, models, logger, plugins }) => {
		const { storage, access, maxSize = defaultMaxSize } = options
		if (!isByteCount(maxSize)) {
			throw new Error('filesPlugin’s maxSize is a number of bytes.')
		}
		storage.start({ url: plugins.http.url() })
		const fields = fieldsOf(models)
		const queries = new Map(
			models
				.filter(({ schema }) => fields.has(schema.name))
				.map((model) => [model.schema.name, model.queries] as const),
		)
		useRunning({
			storage,
			upload: access?.upload ?? signedIn,
			maxSize,
			fields,
			queries,
			logger,
		})
		swept(logger)
		timer = setInterval(() => {
			swept(logger)
		}, sweepEvery)
		timer.unref()
	},
	stop: async () => {
		clearInterval(timer)
		timer = undefined
		await sweeping
		await purged()
		useRunning(undefined)
	},
})

/** Files for the application's file fields; it requires `httpPlugin()`. */
export const filesPlugin: PluginOf<Files> = definition.plugin

/** What `files.upload` takes. */
export interface UploadArgs extends QueryOptions {
	/** The field the file is for: `Post.cover`. */
	readonly for: string
	readonly name: string
}

/** The running files plugin, from server code (D-152). */
export const files: {
	/** Stores a file as `POST /files` does, and gives its id. */
	upload(
		body: Uint8Array | Blob,
		args: UploadArgs,
	): Promise<{ readonly id: string }>
	/**
	 * Copies a file the caller reads for another field, as an upload of its
	 * bytes, and gives the new file's id (D-416).
	 */
	copy(id: string, args: CopyArgs): Promise<{ readonly id: string }>
	/** Compares the storage's keys with `FilesBlob`. */
	check(options?: { readonly delete?: boolean }): Promise<Checked>
	/**
	 * Makes the inline values and variants a field's files lack, keys added
	 * to its options since they were stored, and writes them in their rows'
	 * copies; Master only (D-366).
	 */
	refresh(field: string, options?: QueryOptions): Promise<Refreshed>
} = {
	upload: (body, args) => {
		const given: FileBody = body instanceof Uint8Array ? body : body.stream()
		const type = body instanceof Uint8Array ? undefined : body.type
		return upload(given, body instanceof Uint8Array ? body.length : body.size, {
			...args,
			type,
		})
	},
	copy: (id, args) => copy(id, args),
	check: (options) => check(options),
	refresh: (field, options) => refresh(field, options),
}
