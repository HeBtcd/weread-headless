import fs from 'node:fs';
import { DEFAULT_UA, WEREAD_ORIGIN, readJsonIfExists } from './config.mjs';
import { WereadError, isPlainObject } from './errors.mjs';

const generatedCatalog = JSON.parse(
  fs.readFileSync(new URL('./web-catalog.generated.json', import.meta.url), 'utf8'),
);

export const WEB_CATALOG_META = Object.freeze({
  extractedAt: generatedCatalog.extractedAt,
  origin: generatedCatalog.origin,
  bundleEntry: generatedCatalog.bundleEntry,
  chunksScanned: generatedCatalog.chunksScanned,
  appDecodedCalls: generatedCatalog.appDecodedCalls,
  appStringArraySize: generatedCatalog.appStringArraySize,
  count: generatedCatalog.count,
});

export const KNOWN_WEB_CATALOG = Object.freeze(
  generatedCatalog.endpoints.map((entry) => Object.freeze(entry)),
);

function matchesWereadDomain(domain) {
  const normalized = String(domain || '').toLowerCase();
  return normalized === 'weread.qq.com' || normalized === '.weread.qq.com' || normalized.endsWith('.weread.qq.com');
}

export function loadCookieHeader(stateFile, nowSeconds = Math.floor(Date.now() / 1000)) {
  const storageState = readJsonIfExists(stateFile, null);
  const cookies = Array.isArray(storageState?.cookies) ? storageState.cookies : [];
  const active = [];
  let wrVid = '';
  let wrSkey = '';

  for (const cookie of cookies) {
    if (!cookie || typeof cookie.name !== 'string' || typeof cookie.value !== 'string') continue;
    if (!matchesWereadDomain(cookie.domain)) continue;
    if (typeof cookie.expires === 'number' && cookie.expires > 0 && cookie.expires <= nowSeconds) continue;
    active.push(`${cookie.name}=${cookie.value}`);
    if (cookie.name === 'wr_vid') wrVid = cookie.value;
    if (cookie.name === 'wr_skey') wrSkey = cookie.value;
  }

  return {
    header: active.join('; '),
    count: active.length,
    wrVid,
    wrSkey,
    exists: storageState !== null,
  };
}

export function isSessionExpiredPayload(payload) {
  if (!isPlainObject(payload)) return false;
  const code = payload.errCode ?? payload.errcode;
  return code === -2012 || code === -2010;
}

function parseJsonOrRawText(text) {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { rawText: text };
  }
}

function buildTargetUrl(endpointPath, query) {
  const rawPath = String(endpointPath || '');
  const url = /^https?:\/\//i.test(rawPath)
    ? new URL(rawPath)
    : new URL(rawPath.startsWith('/') ? rawPath : `/${rawPath}`, WEREAD_ORIGIN);
  if (isPlainObject(query)) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

export function createWebHttpClient({
  paths,
  configStore,
  browserSession,
  fetchImpl = globalThis.fetch,
} = {}) {
  async function sendOnce(method, url, { body, headers, cookieHeader, userAgent }) {
    const upperMethod = String(method || 'GET').toUpperCase();
    const requestHeaders = {
      'User-Agent': userAgent,
      Cookie: cookieHeader,
      Referer: `${WEREAD_ORIGIN}/`,
      Origin: WEREAD_ORIGIN,
      ...(headers || {}),
    };

    let serializedBody;
    if (body !== undefined && upperMethod !== 'GET' && upperMethod !== 'HEAD') {
      if (typeof body === 'string') {
        serializedBody = body;
      } else {
        serializedBody = JSON.stringify(body);
        if (!Object.keys(requestHeaders).some((k) => k.toLowerCase() === 'content-type')) {
          requestHeaders['Content-Type'] = 'application/json;charset=UTF-8';
        }
      }
    }

    const response = await fetchImpl(url, {
      method: upperMethod,
      headers: requestHeaders,
      ...(serializedBody !== undefined ? { body: serializedBody } : {}),
    });

    const text = await response.text();
    const raw = parseJsonOrRawText(text);
    return { response, raw };
  }

  async function request(method, endpointPath, { query, body, headers = {}, autoRefresh = true } = {}) {
    const cfg = configStore ? configStore.get() : {};
    const userAgent = cfg.userAgent || DEFAULT_UA;
    const url = buildTargetUrl(endpointPath, query);

    let cookies = loadCookieHeader(paths.stateFile);
    if (!cookies.wrSkey) {
      throw new WereadError('NOT_LOGGED_IN', 'WeRead session cookie wr_skey is missing; run session login first', {
        details: { stateFile: paths.stateFile, stateExists: cookies.exists },
      });
    }

    let { response, raw } = await sendOnce(method, url, {
      body,
      headers,
      cookieHeader: cookies.header,
      userAgent,
    });

    let refreshed = false;
    if (autoRefresh && isSessionExpiredPayload(raw) && browserSession) {
      await browserSession.refreshSkey();
      refreshed = true;
      cookies = loadCookieHeader(paths.stateFile);
      ({ response, raw } = await sendOnce(method, url, {
        body,
        headers,
        cookieHeader: cookies.header,
        userAgent,
      }));
      if (isSessionExpiredPayload(raw)) {
        throw new WereadError('SESSION_EXPIRED', 'WeRead session remained expired after cookie refresh', {
          status: response.status,
          details: { url, refreshed, raw },
        });
      }
    }

    const errCode = raw?.errCode ?? raw?.errcode ?? 0;
    return {
      ok: response.ok && !errCode,
      status: response.status,
      method: String(method || 'GET').toUpperCase(),
      url,
      refreshed,
      raw,
    };
  }

  return {
    request,
    loadCookieHeader: () => loadCookieHeader(paths.stateFile),
  };
}
