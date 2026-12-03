// FEAT-09.32: synchronous Russian fallback kept for Node unit & component tests.
// build.mjs aliases this module to `export default null` in production bundles
// so Russian loads on demand from /teleharness/locales/ru.json (~375 KB raw saved).
export { default } from "./ru.js";
