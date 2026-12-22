// Whether a query was sent apart from the open transaction (D-400): the
// in-memory adapter has one store, and must not have it wait for the end of
// the transaction it left (D-484).
import { AsyncLocalStorage } from 'node:async_hooks'

export const aside: AsyncLocalStorage<true> = new AsyncLocalStorage<true>()
