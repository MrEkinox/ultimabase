// Steps of the server run as one named Hono middleware: a tracer that makes
// a span of each middleware, as Sentry does, makes one for them all (D-451).
import type { Context, MiddlewareHandler, Next } from 'hono'
import type { HttpEnv } from './app.ts'

/**
 * `steps` as the middleware `name`, in Hono's order: a step's `next` runs
 * the following one, the last one's the routes. A step's `Error` is
 * answered by `fail` where it was thrown, as Hono's `onError` would, so the
 * steps before it still read the answer: CORS stamps a refusal (D-205).
 */
export function chain(
	name: string,
	fail: (error: Error, c: Context) => Response,
	...steps: readonly MiddlewareHandler<HttpEnv>[]
): MiddlewareHandler<HttpEnv> {
	const run = (c: Context<HttpEnv, string>, next: Next): Promise<void> => {
		const at = async (index: number): Promise<void> => {
			const step = steps[index]
			if (step === undefined) return next()
			try {
				const answer = await step(c, () => at(index + 1))
				if (answer !== undefined) c.res = answer
			} catch (error) {
				if (!(error instanceof Error)) throw error
				// Sentry reports the error it reads there.
				c.error = error
				c.res = fail(error, c)
			}
		}
		return at(0)
	}
	return Object.defineProperty(run, 'name', { value: name })
}
