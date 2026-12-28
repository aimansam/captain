import { AsyncLocalStorage } from 'node:async_hooks';

// Who a request's work is done for, so the activity log can name them without every function
// passing it on. It follows the work into jobs the request starts; what Captain does by itself
// (timers, startup) has nobody.
const store = new AsyncLocalStorage();

/** Run `fn` on behalf of `name` (null: Captain itself). */
export const asActor = (name, fn) => store.run({ name: name || null }, fn);

export const currentActor = () => store.getStore()?.name ?? null;
