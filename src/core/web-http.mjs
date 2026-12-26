import { DEFAULT_UA, WEREAD_ORIGIN, readJsonIfExists } from './config.mjs';
import { WereadError, isPlainObject } from './errors.mjs';

export const KNOWN_WEB_CATALOG = Object.freeze([
  { method: 'GET', path: '/web/shelf/sync', module: 'shelf', note: 'Returns books, archive folders, and bookProgress' },
  { method: 'GET', path: '/web/search/global', module: 'search', note: 'Query: keyword, maxIdx=0, fragmentSize=120, count=5' },
  { method: 'POST', path: '/web/book/chapterInfos', module: 'book', note: 'Body: { bookIds: [bookId], synckeys: [0], teenmode: 0 }' },
  { method: 'GET', path: '/web/book/bookmarklist', module: 'notes', note: 'Query: bookId, syncKey=0 (camelCase syncKey=0 is required or endpoint returns {})' },
  { method: 'GET', path: '/web/review/list', module: 'review', note: 'Query: bookId, listType=11, listMode=3, syncKey=0, mine=1 (type=4 book review, type=1 chapter thought)' },
  { method: 'POST', path: '/web/review/add', module: 'review', note: 'Body: { bookId, chapterUid, content, type, isPrivate, abstract, range }' },
  { method: 'POST', path: '/web/review/delete', module: 'review', note: 'Body: { reviewId }' },
  { method: 'GET', path: '/web/review/commentloadmore', module: 'review', note: 'Query: reviewId, maxIdx, count, isExpandAll' },
  { method: 'POST', path: '/web/review/comment', module: 'review', note: 'Body: { reviewId, content, commentId? }' },
  { method: 'POST', path: '/web/book/addBookmark', module: 'notes', note: 'Body: { bookId, chapterUid, range, markText (base64 UTF-8), colorStyle (1-5), style (0-2), type: 1 }' },
  { method: 'POST', path: '/web/book/updateBookmark', module: 'notes', note: 'Body: { bookmarkId, colorStyle?, style? }' },
  { method: 'POST', path: '/web/book/removeBookmark', module: 'notes', note: 'Body: { bookmarkId }' },
  { method: 'POST', path: '/mp/shelf/addToShelf', module: 'shelf', note: 'Body: { bookIds: [...] }' },
  { method: 'POST', path: '/web/shelf/removeFromShelf', module: 'shelf', note: 'Body: { bookIds: [...] }' },
  { method: 'POST', path: '/web/book/read', module: 'reader', note: 'Updates reading progress; blocked by Ghost Mode unless explicitly allowed' },
  { method: 'PAGE', path: '/web/upload', module: 'shelf', note: 'Local book import via input.bookUpload_fileSelectPanel_file -> /web/cos/getcredential -> COS -> /web/cos/receive (TXT <= 20 MiB, others <= 300 MiB)' },
]);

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
