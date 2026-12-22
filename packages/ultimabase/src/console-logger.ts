// The logger the kernel writes to when the application gives none (D-58,
// D-88, D-93): a readable line in a terminal, one JSON line with pino's
// fields everywhere else, unless the application chooses (D-455).
import { inspect, styleText } from 'node:util'
import type { Logger } from './app-options.ts'

type Level = 'info' | 'warn' | 'error'

const colors = { info: 'green', warn: 'yellow', error: 'red' } as const

/**
 * What an error carries that says why it was thrown: its code and the errors
 * behind it, but those of `path`, which lead back to it. Its other properties
 * may hold a row's values, and stay out (D-499).
 */
function behind(error: Error, path: readonly Error[]) {
	const { code, cause, errors }: ErrorLike = error
	const more: readonly unknown[] = Array.isArray(errors) ? errors : []
	const causes = [cause, ...more]
	return {
		code:
			typeof code === 'string' || typeof code === 'number' ? code : undefined,
		causes: causes.filter(
			(one): one is Error => one instanceof Error && !path.includes(one),
		),
	}
}
interface ErrorLike extends Error {
	readonly code?: unknown
	readonly errors?: unknown
}

/** An error as pino's `err` serializer writes it, with the errors behind it. */
function serialized(value: unknown, path: readonly Error[] = []): unknown {
	if (!(value instanceof Error)) return value
	const within = [...path, value]
	const { code, causes } = behind(value, within)
	return {
		type: value.name,
		message: value.message,
		stack: value.stack,
		code,
		...(causes.length > 0 && {
			causes: causes.map((one) => serialized(one, within)),
		}),
	}
}

/** An error's stack, then its code and the errors behind it, indented. */
function stackOf(error: Error, path: readonly Error[] = []): string {
	const within = [...path, error]
	const { code, causes } = behind(error, within)
	return [
		error.stack ?? `${error.name}: ${error.message}`,
		...(code === undefined ? [] : [`code: ${code}`]),
		...causes.map((one) => `cause: ${stackOf(one, within)}`),
	]
		.join('\n')
		.replaceAll(/^/gmu, '    ')
		.slice(path.length === 0 ? 0 : 4)
}

/** A value JSON cannot hold, such as a BigInt or a cycle, as `inspect` shows it. */
function safe(value: unknown): unknown {
	try {
		JSON.stringify(value)
		return value
	} catch {
		return inspect(value, { breakLength: Infinity })
	}
}

function json(level: Level, fields: object, msg: string | undefined): string {
	const entry = {
		level,
		time: Date.now(),
		...Object.fromEntries(
			Object.entries(fields).map(([key, value]) => [key, serialized(value)]),
		),
		...(msg === undefined ? {} : { msg }),
	}
	try {
		return JSON.stringify(entry)
	} catch {
		return JSON.stringify(entry, (key, value: unknown) =>
			key === '' ? value : safe(value),
		)
	}
}

/** A value as `key=value` shows it: quoted when it would read ambiguously. */
function shown(value: unknown): string {
	if (typeof value === 'string' && /^[^\s"=]+$/u.test(value)) return value
	return JSON.stringify(safe(value)) ?? String(value)
}

/** `10:42:07 INFO  [cache] Warm. size=2`, then each error's stack, indented. */
function readable(
	level: Level,
	fields: object,
	msg: string | undefined,
	stream: NodeJS.WriteStream,
): string {
	const { name, ...rest }: { readonly name?: unknown } = fields
	const errors = Object.values(rest).filter((value) => value instanceof Error)
	const details = Object.entries(rest)
		.filter(([, value]) => !(value instanceof Error))
		.map(([key, value]) => `${key}=${shown(value)}`)
	const line = [
		styleText('dim', new Date().toTimeString().slice(0, 8), { stream }),
		styleText(colors[level], level.toUpperCase().padEnd(5), { stream }),
		name === undefined ? undefined : `[${shown(name)}]`,
		msg,
		...details,
	]
	const stacks = errors.map((error) => stackOf(error))
	return [line.filter((part) => part !== undefined).join(' '), ...stacks].join(
		'\n',
	)
}

/** The format a `consoleLogger` writes in, on every stream (D-455). */
type Format = 'text' | 'json'

function logger(format: Format | undefined, bindings: object): Logger {
	const log =
		(level: Level) =>
		(first: string | object, message?: string): void => {
			const fields = {
				...bindings,
				...(typeof first === 'string' ? {} : first),
			}
			const msg = typeof first === 'string' ? first : message
			// console.info writes to stdout, console.warn and console.error to stderr.
			const stream = level === 'info' ? process.stdout : process.stderr
			const text = format === undefined ? stream.isTTY : format === 'text'
			console[level](
				text ? readable(level, fields, msg, stream) : json(level, fields, msg),
			)
		}
	return {
		info: log('info'),
		warn: log('warn'),
		error: log('error'),
		child: (more) => logger(format, { ...bindings, ...more }),
	}
}

/**
 * The logger the kernel writes to without a `logger`: `format: 'text'` writes
 * a readable line, `'json'` one JSON line; without it, text in a terminal and
 * JSON elsewhere (D-93, D-455).
 */
export function consoleLogger(
	options: { readonly format?: Format } = {},
): Logger {
	return logger(options.format, {})
}
