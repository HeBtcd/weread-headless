import { DEFAULT_SKILL_VERSION, GATEWAY_URL } from './config.mjs';
import { WereadError, isPlainObject } from './errors.mjs';

export const KNOWN_GATEWAY_CATALOG = Object.freeze([
  { api_name: '/store/search', module: 'search', note: 'scope: 0=all, 10=ebook, 14=audio, 6=author, 12=fulltext, 13=booklist, 2=mp, 4=article' },
  { api_name: '/shelf/sync', module: 'shelf', note: 'Returns user shelf books and archive state' },
  { api_name: '/book/info', module: 'book', note: 'deepLink query param v provides web reader encodeId' },
  { api_name: '/book/chapterinfo', module: 'book', note: 'Returns chapterUid list and titles' },
  { api_name: '/book/getprogress', module: 'book', note: 'Returns reading progress for a bookId' },
  { api_name: '/book/bookmarklist', module: 'notes', note: 'User highlights are returned under updated (not bookmarks)' },
  { api_name: '/book/bestbookmarks', module: 'notes', note: 'Popular highlights across readers' },
  { api_name: '/book/underlines', module: 'notes', note: 'Underline records for a book' },
  { api_name: '/book/readreviews', module: 'review', note: 'Reviews associated with reading a book' },
  { api_name: '/book/recommend', module: 'discover', note: 'Recommended books' },
  { api_name: '/review/list', module: 'review', note: 'Public thoughts/reviews list' },
  { api_name: '/review/list/mine', module: 'review', note: 'Requires lowercase bookid parameter' },
  { api_name: '/review/single', module: 'review', note: 'Single review detail by reviewId' },
]);

export function extractEncodeIdFromBookInfo(bookInfoRaw) {
  if (!isPlainObject(bookInfoRaw)) return null;
  const candidates = [bookInfoRaw, bookInfoRaw.data, bookInfoRaw.book].filter(isPlainObject);
  for (const obj of candidates) {
    if (typeof obj.encodeId === 'string' && obj.encodeId.length > 0) {
      return obj.encodeId;
    }
    const deepLink = obj.deepLink || obj.deep_link;
    if (typeof deepLink === 'string' && deepLink.length > 0) {
      try {
        const parsed = new URL(deepLink);
        const v = parsed.searchParams.get('v');
        if (v) return v;
      } catch {
        const match = deepLink.match(/[?&]v=([^&#]+)/);
        if (match) return decodeURIComponent(match[1]);
      }
    }
  }
  return null;
}

function parseJsonOrRawText(text) {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { rawText: text };
  }
}

export function createGatewayClient({
  paths,
  configStore,
  fetchImpl = globalThis.fetch,
  gatewayUrl = GATEWAY_URL,
} = {}) {
  async function call(apiName, params = {}, opts = {}) {
    if (typeof apiName !== 'string' || !apiName.startsWith('/')) {
      throw new WereadError('INVALID_API_NAME', 'apiName must be a string starting with "/"', {
        details: { apiName },
      });
    }
    if (params !== undefined && !isPlainObject(params)) {
      throw new WereadError('INVALID_PARAMS', 'gateway params must be a plain object');
    }

    const cfg = configStore ? configStore.get() : {};
    const apiKey = opts.apiKey || process.env.WEREAD_API_KEY || cfg.apiKey || '';
    if (!apiKey) {
      throw new WereadError('MISSING_API_KEY', 'WEREAD_API_KEY is not configured');
    }

    const skillVersion = opts.skillVersion || process.env.WEREAD_SKILL_VERSION || cfg.skillVersion || DEFAULT_SKILL_VERSION;
    const flatBody = {
      ...(params || {}),
      api_name: apiName,
      skill_version: skillVersion,
    };

    const response = await fetchImpl(gatewayUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(flatBody),
    });

    const text = await response.text();
    const raw = parseJsonOrRawText(text);
    const errCode = raw?.errcode ?? raw?.errCode ?? 0;

    if (
      errCode === 99 &&
      raw?.upgrade_info?.latest_version &&
      !opts._retried
    ) {
      const nextVersion = String(raw.upgrade_info.latest_version);
      if (configStore) {
        configStore.update({ skillVersion: nextVersion });
      }
      const retried = await call(apiName, params, {
        ...opts,
        apiKey,
        skillVersion: nextVersion,
        _retried: true,
      });
      return {
        ...retried,
        upgradedFrom: skillVersion,
      };
    }

    return {
      ok: response.ok && !errCode,
      apiName,
      skillVersion,
      status: response.status,
      ...(opts._retried ? { upgradedFrom: null } : {}),
      raw,
    };
  }

  return {
    paths,
    catalog() {
      return KNOWN_GATEWAY_CATALOG;
    },
    call,
    extractEncodeIdFromBookInfo,
  };
}
