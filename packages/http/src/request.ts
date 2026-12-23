// What each route's context holds (D-106, D-108, D-364): the caller, the
// application's logger, and a body that, when it is not the JSON or the form
// it claims, is the client's error.
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { Caller } from 'ultimabase'
import { appLogger } from 'ultimabase/internal'
import type { HttpEnv } from './app.ts'

/** `c.req[method]`, its parsing failure, `parsing`, a 400. */
function malformed(
	c: Context<HttpEnv>,
	method: 'json' | 'formData' | 'parseBody',
	parsing: typeof SyntaxError | typeof TypeError,
	message: string,
): void {
	const read: (...args: never[]) => Promise<unknown> = c.req[method].bind(c.req)
	Object.defineProperty(c.req, method, {
		value: async (...args: never[]) => {
			try {
				return await read(...args)
			} catch (error) {
				if (!(error instanceof parsing)) throw error
				throw new HTTPException(400, { message, cause: error })
			}
		},
	})
}

/**
 * Whether `error` came from the client leaving: its body read cut, or the
 * request's signal, as a `fetch` given it throws. A reset of the server's own
 * connection names the call that failed.
 */
export const isLeaving = (error: unknown, signal: AbortSignal): boolean =>
	signal.aborted &&
	(error === signal.reason ||
		(error instanceof Error &&
			Reflect.get(error, 'code') === 'ECONNRESET' &&
			!('syscall' in error)))

export function hold(
	c: Context<HttpEnv>,
	caller: Caller,
	address: string,
): void {
	c.set('caller', caller)
	c.set('address', address)
	c.set('logger', appLogger())
	// Only parsing the body throws these here, not the server's code.
	malformed(c, 'json', SyntaxError, 'Malformed JSON in request body')
	const form = 'Malformed form data in request body'
	malformed(c, 'formData', TypeError, form)
	malformed(c, 'parseBody', TypeError, form)
}
