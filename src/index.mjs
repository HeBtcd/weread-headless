export { createRuntime } from './core/runtime.mjs';
export { parseCoIndex, buildVisibleIndex, locateAll, locateExact, stripZeroWidth, isZeroWidth } from './core/coindex.mjs';
export { shouldBlockGhostRequest, attachGhostModeRoute, PRE_RENDER_INIT_SCRIPT } from './core/browser.mjs';
export { KNOWN_GATEWAY_CATALOG, extractEncodeIdFromBookInfo } from './core/gateway.mjs';
export { KNOWN_WEB_CATALOG } from './core/web-http.mjs';
export { KNOWN_CLIENT_CATALOG, createClientHttpClient } from './core/client-http.mjs';
export { encodeBookId, selectBestCapture } from './core/reader.mjs';
export { WereadError, isPlainObject } from './core/errors.mjs';
export {
  resolvePaths,
  DEFAULT_UA,
  DEFAULT_SKILL_VERSION,
  CLIENT_API_ORIGIN,
  DEFAULT_CLIENT_V,
  DEFAULT_CLIENT_UA,
  detectBrowserExecutable,
} from './core/config.mjs';
