import { CLIENT_API_ORIGIN, DEFAULT_CLIENT_UA, DEFAULT_CLIENT_V } from './config.mjs';
import { WereadError, isPlainObject } from './errors.mjs';

export const KNOWN_CLIENT_CATALOG = Object.freeze([
  { method: 'GET', path: '/shelf/sync', module: 'shelf', note: 'Query: userFlag=0, synckey=, teenmode=0, album=1; requires native client vid/skey headers and non-WeRead User-Agent (e.g. okhttp/4.12.0)' },
  { method: 'POST', path: '/shelf/archive', module: 'shelf', note: 'Body: { bookIds, albumIds: [], archiveId (0 creates new folder), name }' },
  { method: 'POST', path: '/shelf/deleteArchive', module: 'shelf', note: 'Body: { archiveId, removeBooks: 0 }; always pass removeBooks: 0 and never delete built-in archiveId 1' },
]);

function parseJsonOrRawText(text) {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { rawText: text };
  }
}

function buildTargetUrl(origin, endpointPath, query) {
  const rawPath = String(endpointPath || '');
  const url = /^https?:\/\//i.test(rawPath)
    ? new URL(rawPath)
    : new URL(rawPath.startsWith('/') ? rawPath : `/${rawPath}`, origin);
  if (isPlainObject(query)) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

export function createClientHttpClient({
  configStore,
  fetchImpl = globalThis.fetch,
  origin = CLIENT_API_ORIGIN,
} = {}) {
  async function request(
    method,
    endpointPath,
    { query, body, headers = {}, vid, skey, clientVersion, clientUserAgent } = {},
  ) {
    const cfg = configStore ? configStore.get() : {};
    const resolvedVid = vid || cfg.clientVid || '';
    const resolvedSkey = skey || cfg.clientSkey || '';
    const resolvedVersion = clientVersion || cfg.clientVersion || DEFAULT_CLIENT_V;
    const resolvedUa = clientUserAgent || cfg.clientUserAgent || DEFAULT_CLIENT_UA;

    if (!resolvedVid || !resolvedSkey) {
      throw new WereadError(
        'MISSING_CLIENT_CREDENTIALS',
        'WeRead native client vid and skey are required; configure WEREAD_CLIENT_VID and WEREAD_CLIENT_SKEY or run session configure',
      );
    }

    const upperMethod = String(method || 'GET').toUpperCase();
    const url = buildTargetUrl(origin, endpointPath, query);
    const requestHeaders = {
      vid: String(resolvedVid),
      skey: String(resolvedSkey),
      v: String(resolvedVersion),
      'User-Agent': resolvedUa,
      Accept: 'application/json',
      ...(headers || {}),
    };

    let serializedBody;
    if (body !== undefined && upperMethod !== 'GET' && upperMethod !== 'HEAD') {
      if (typeof body === 'string') {
        serializedBody = body;
      } else {
        serializedBody = JSON.stringify(body);
        if (!Object.keys(requestHeaders).some((k) => k.toLowerCase() === 'content-type')) {
          requestHeaders['Content-Type'] = 'application/json';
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
    const errCode = raw?.errCode ?? raw?.errcode ?? 0;
    const sessionExpired = response.status === 401 || errCode === -2012 || errCode === -2013;

    return {
      ok: response.ok && !errCode,
      status: response.status,
      method: upperMethod,
      url,
      sessionExpired,
      raw,
    };
  }

  return {
    request,
    catalog() {
      return KNOWN_CLIENT_CATALOG;
    },
  };
}
