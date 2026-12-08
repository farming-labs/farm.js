/**
 * Farm.js Middleware System
 *
 * Export public API
 */

export {
  middleware,
  getRateLimitStatus,
  memoryRateLimitStorage,
  UnsupportedRateLimitStorageError,
} from "./chain";
export { createContext } from "./context";
export { MiddlewareManager } from "./manager";
export {
  getMiddlewareContext,
  getMiddlewareData,
  getMiddlewareValue,
  _runWithMiddlewareContext,
  _runWithMiddlewareData,
} from "./server";
export { unwrapMiddleware, getFromMiddleware, hasMiddlewareData } from "./helpers";
export {
  createProductionMiddlewareRunner,
  applyProductionMiddlewareHeaders,
  matchesMiddlewareConfig,
} from "./production-runtime";
// The segments every route matcher compares against, for a runner outside core
// that has to agree with the router about which route a request is for.
export { canonicalizeRequestPathSegments, canonicalizeRequestPathname } from "../utils/decode";
// The cookie rules core's own jar applies, for a runner outside core that has to
// emit the same Set-Cookie headers.
export {
  parseMiddlewareCookieHeader,
  serializeMiddlewareCookie,
  serializeMiddlewareCookieDeletion,
} from "./cookie-header";
export * from "./vite-plugin";

export type {
  FarmMiddlewareRequest,
  MiddlewareContext,
  MiddlewareFunction,
  RequestMiddleware,
  RequestMiddlewareContext,
  MiddlewareStore,
  ReadonlyMiddlewareStore,
  MiddlewareChain,
  MiddlewareConfig,
  CookieJar,
  CookieOptions,
  RateLimitConfig,
  RateLimitIncrementResult,
  RateLimitStorage,
  RateLimitStatus,
  MemoryRateLimitStorageOptions,
  NextFunction,
  MiddlewareResult,
  FarmMiddlewareConfig,
} from "./types";
