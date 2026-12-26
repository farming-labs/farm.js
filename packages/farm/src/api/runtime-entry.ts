// The published `@farm.js/core/api/runtime`. Core imports `./runtime` itself: the plugin route factory
// here loads better-call and all of zod, which `farm dev` and `farm build` only need for a plugin
// that declares routes.
export * from "./runtime";
export { mergePluginAPIRoutes } from "./plugin-route-runtime";
