// Next's react-server build reads AsyncLocalStorage off globalThis (edge-style).
// Provide Node's before any next/dist/server/app-render module is loaded.
import { AsyncLocalStorage } from "node:async_hooks";
(globalThis as unknown as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage;
export {};
