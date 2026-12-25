export { createRuntime } from './core/runtime.mjs';
export { parseCoIndex, buildVisibleIndex, locateAll, locateExact, stripZeroWidth, isZeroWidth } from './core/coindex.mjs';
export { shouldBlockGhostRequest, attachGhostModeRoute, PRE_RENDER_INIT_SCRIPT } from './core/browser.mjs';
export { KNOWN_GATEWAY_CATALOG, extractEncodeIdFromBookInfo } from './core/gateway.mjs';
export { encodeBookId, selectBestCapture } from './core/reader.mjs';
export { WereadError, isPlainObject } from './core/errors.mjs';
export { resolvePaths, DEFAULT_UA, DEFAULT_SKILL_VERSION, detectBrowserExecutable } from './core/config.mjs';
