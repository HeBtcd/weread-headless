import vm from 'node:vm';
import { DEFAULT_UA, WEREAD_ORIGIN } from './config.mjs';

export const VERIFIED_WEB_NOTES = Object.freeze({
  '/web/shelf/sync': 'Returns books, archive folders, and bookProgress',
  '/web/search/global': 'Query: keyword, maxIdx=0, fragmentSize=120, count=5',
  '/web/book/chapterInfos': 'Body: { bookIds: [bookId], synckeys: [0], teenmode: 0 }',
  '/web/book/bookmarklist': 'Query: bookId, syncKey=0 (camelCase syncKey=0 is required or endpoint returns {})',
  '/web/review/list': 'Query: bookId, listType=11, listMode=3, syncKey=0, mine=1 (type=4 book review, type=1 chapter thought)',
  '/web/review/add': 'Body: { bookId, chapterUid, content, type, isPrivate, abstract, range }',
  '/web/review/delete': 'Body: { reviewId }',
  '/web/review/commentloadmore': 'Query: reviewId, maxIdx, count, isExpandAll',
  '/web/review/comment': 'Body: { reviewId, content, commentId? }',
  '/web/book/addBookmark': 'Body: { bookId, chapterUid, range, markText (base64 UTF-8), colorStyle (1-5), style (0-2), type: 1 }',
  '/web/book/updateBookmark': 'Body: { bookmarkId, colorStyle?, style? }',
  '/web/book/removeBookmark': 'Body: { bookmarkId }',
  '/mp/shelf/addToShelf': 'Body: { bookIds: [...] }',
  '/web/shelf/removeFromShelf': 'Body: { bookIds: [...] }',
  '/web/book/read': 'Updates reading progress; blocked by Ghost Mode unless explicitly allowed',
  '/web/upload': 'Local book import via input.bookUpload_fileSelectPanel_file -> /web/cos/getcredential -> COS -> /web/cos/receive (TXT <= 20 MiB, others <= 300 MiB)',
});

const ASSET_EXT_RE = /\.(js|css|png|svg|jpg|jpeg|webp|ico|woff|woff2|ttf|gif|mp3|mp4|json)$/i;
const ENDPOINT_RE = /["'`](\/(?:web|mp)\/[a-zA-Z0-9_/\-:]+)["'`]/g;
const ROUTE_PREFIX_RE = /(?:path|['"]path['"])\s*:\s*$/;
const POST_HINT_RE = /\.post\(|method['"]?\s*[:=]\s*['"]post/i;
const GET_HINT_RE = /\.get\(|method['"]?\s*[:=]\s*['"]get/i;

export function extractBalancedFunction(source, startIdx) {
  const openBrace = source.indexOf('{', startIdx);
  if (openBrace === -1) return null;
  let depth = 0;
  let quote = '';
  for (let i = openBrace; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

function extractRotationIife(source, arrName) {
  const callRe = new RegExp(`\\(${arrName}\\s*,\\s*(?:0x[0-9a-f]+|\\d+)\\s*\\)`, 'i');
  const match = callRe.exec(source);
  if (!match) return null;
  const callEnd = match.index + match[0].length;
  const prefix = source.slice(Math.max(0, match.index - 2000), match.index);
  const fnIdx = prefix.lastIndexOf('(function(');
  if (fnIdx === -1) return null;
  const absStart = Math.max(0, match.index - 2000) + fnIdx;
  if (source[callEnd] === ')') {
    return source.slice(absStart, callEnd + 1);
  }
  return `${source.slice(absStart, callEnd)})`;
}

export function deobfuscateStringArray(source) {
  const arrHeaderRe = /function\s+(_0x[0-9a-f]+)\(\)\{\s*var\s+_0x[0-9a-f]+=\[/i;
  const arrMatch = arrHeaderRe.exec(source);
  if (!arrMatch) {
    return { decoded: source, replacedCount: 0, arraySize: 0, decoderName: null };
  }
  const arrName = arrMatch[1];
  const arrFn = extractBalancedFunction(source, arrMatch.index);
  if (!arrFn) {
    return { decoded: source, replacedCount: 0, arraySize: 0, decoderName: null };
  }

  const decHeaderRe = new RegExp(
    `function\\s+(_0x[0-9a-f]+)\\([^)]*\\)\\{\\s*var\\s+_0x[0-9a-f]+\\s*=\\s*${arrName}\\(\\);`,
    'i',
  );
  const decMatch = decHeaderRe.exec(source);
  if (!decMatch) {
    return { decoded: source, replacedCount: 0, arraySize: 0, decoderName: null };
  }
  const decName = decMatch[1];
  const decFn = extractBalancedFunction(source, decMatch.index);
  if (!decFn) {
    return { decoded: source, replacedCount: 0, arraySize: 0, decoderName: null };
  }

  const rotIife = extractRotationIife(source, arrName);
  const ctx = vm.createContext({});
  vm.runInContext(`${arrFn};\n${decFn};\n${rotIife ? `${rotIife};` : ''}`, ctx, { timeout: 5000 });
  const decodeFn = ctx[decName];
  const arr = ctx[arrName]();
  const arraySize = Array.isArray(arr) ? arr.length : 0;

  if (typeof decodeFn !== 'function') {
    return { decoded: source, replacedCount: 0, arraySize, decoderName: decName };
  }

  const aliases = new Set([decName]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const m of source.matchAll(/(?:var|let|const|,)\s*(_0x[0-9a-f]+)\s*=\s*(_0x[0-9a-f]+)\b/gi)) {
      if (aliases.has(m[2]) && !aliases.has(m[1])) {
        aliases.add(m[1]);
        changed = true;
      }
    }
  }

  const aliasPattern = [...aliases].join('|');
  const callRe = new RegExp(`\\b(?:${aliasPattern})\\((0x[0-9a-f]+|\\d+)(?:\\s*,\\s*['"][^'"]+['"])?\\)`, 'g');
  let replacedCount = 0;
  const decoded = source.replace(callRe, (full, num) => {
    try {
      const val = decodeFn(Number(num));
      if (typeof val === 'string') {
        replacedCount += 1;
        return JSON.stringify(val);
      }
    } catch {}
    return full;
  });

  return { decoded, replacedCount, arraySize, decoderName: decName };
}

export function extractChunkFiles(decodedApp) {
  const files = new Set();
  for (const mapMatch of decodedApp.matchAll(/["']js\/["'][^;]{0,250}(\{[^}]+\})/g)) {
    for (const pair of mapMatch[1].matchAll(/(0x[0-9a-f]+|\d+)\s*:\s*["']([0-9a-f]{8})["']/gi)) {
      files.add(`${Number(pair[1])}.${pair[2]}.js`);
    }
  }
  return [...files];
}

export function extractEndpointsFromSource(decodedSource, chunkLabel = 'unknown') {
  const map = new Map();
  ENDPOINT_RE.lastIndex = 0;
  let match;
  while ((match = ENDPOINT_RE.exec(decodedSource)) !== null) {
    const ep = match[1];
    if (ep.startsWith('/web/wrweb') || ASSET_EXT_RE.test(ep)) continue;
    const before = decodedSource.slice(Math.max(0, match.index - 24), match.index);
    const windowText = decodedSource.slice(
      Math.max(0, match.index - 160),
      Math.min(decodedSource.length, match.index + match[0].length + 160),
    );
    const isRoute = ROUTE_PREFIX_RE.test(before) || ep.includes('/:');
    if (!map.has(ep)) {
      map.set(ep, {
        path: ep,
        kind: isRoute ? 'route' : 'api',
        methods: new Set(),
        chunks: new Set(),
      });
    }
    const entry = map.get(ep);
    if (isRoute) entry.kind = 'route';
    if (POST_HINT_RE.test(windowText)) entry.methods.add('POST');
    if (GET_HINT_RE.test(windowText)) entry.methods.add('GET');
    entry.chunks.add(chunkLabel);
  }
  return map;
}

function inferModule(endpointPath) {
  const parts = String(endpointPath || '').split('/').filter(Boolean);
  if (parts.length >= 2) return parts[1].replace(/^:/, '') || parts[0];
  return parts[0] || 'web';
}

function mergeEndpointMap(target, incoming) {
  for (const [ep, info] of incoming.entries()) {
    if (!target.has(ep)) {
      target.set(ep, {
        path: ep,
        kind: info.kind,
        methods: new Set(info.methods),
        chunks: new Set(info.chunks),
      });
      continue;
    }
    const existing = target.get(ep);
    if (info.kind === 'route' && existing.kind !== 'api') {
      existing.kind = 'route';
    } else if (info.kind === 'api') {
      existing.kind = 'api';
    }
    for (const method of info.methods) existing.methods.add(method);
    for (const chunk of info.chunks) existing.chunks.add(chunk);
  }
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = [];
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

export async function extractLiveWebCatalog({
  fetchImpl = globalThis.fetch,
  origin = WEREAD_ORIGIN,
  userAgent = DEFAULT_UA,
} = {}) {
  const headers = { 'User-Agent': userAgent };
  const merged = new Map();
  let chunksScanned = 0;

  const shelfRes = await fetchImpl(`${origin}/web/shelf`, { headers });
  const shelfHtml = await shelfRes.text();
  const appMatch = shelfHtml.match(/https:\/\/cdn\.weread\.qq\.com\/web\/wrwebnjlogic\/js\/(app\.[0-9a-f]+\.js)/);
  if (!appMatch) {
    throw new Error('Could not discover wrwebnjlogic app bundle URL from /web/shelf');
  }
  const bundleEntry = appMatch[0];
  const baseUrl = bundleEntry.slice(0, bundleEntry.lastIndexOf('/') + 1);

  const appSource = await (await fetchImpl(bundleEntry, { headers })).text();
  const appDeob = deobfuscateStringArray(appSource);
  mergeEndpointMap(merged, extractEndpointsFromSource(appDeob.decoded, appMatch[1]));
  chunksScanned += 1;

  const chunkFiles = extractChunkFiles(appDeob.decoded);
  await runWithConcurrency(chunkFiles, 6, async (file) => {
    try {
      const res = await fetchImpl(`${baseUrl}${file}`, { headers });
      if (!res.ok) return;
      const source = await res.text();
      const deob = deobfuscateStringArray(source);
      mergeEndpointMap(merged, extractEndpointsFromSource(deob.decoded, file));
      chunksScanned += 1;
    } catch {}
  });

  try {
    const homeHtml = await (await fetchImpl(`${origin}/`, { headers })).text();
    const nuxtUrls = new Set(
      [...homeHtml.matchAll(/https:\/\/cdn\.weread\.qq\.com\/web\/wrweb-next\/_nuxt\/[A-Za-z0-9_.-]+\.js/g)]
        .map((m) => m[0])
        .filter((u) => !u.includes('-legacy.js')),
    );
    await runWithConcurrency([...nuxtUrls], 6, async (url) => {
      try {
        const res = await fetchImpl(url, { headers });
        if (!res.ok) return;
        const source = await res.text();
        const label = `nuxt:${url.slice(url.lastIndexOf('/') + 1)}`;
        mergeEndpointMap(merged, extractEndpointsFromSource(source, label));
        chunksScanned += 1;
      } catch {}
    });
  } catch {}

  for (const [verifiedPath, note] of Object.entries(VERIFIED_WEB_NOTES)) {
    if (!merged.has(verifiedPath)) {
      merged.set(verifiedPath, {
        path: verifiedPath,
        kind: verifiedPath === '/web/upload' ? 'route' : 'api',
        methods: new Set(),
        chunks: new Set(['verified']),
      });
    }
    merged.get(verifiedPath).note = note;
  }

  const endpoints = [...merged.values()]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((entry) => ({
      path: entry.path,
      module: inferModule(entry.path),
      kind: entry.kind,
      methods: [...entry.methods].sort(),
      chunks: [...entry.chunks].sort(),
      ...(entry.note ? { note: entry.note } : {}),
      verified: Object.prototype.hasOwnProperty.call(VERIFIED_WEB_NOTES, entry.path),
    }));

  return {
    extractedAt: new Date().toISOString(),
    origin,
    bundleEntry,
    chunksScanned,
    appDecodedCalls: appDeob.replacedCount,
    appStringArraySize: appDeob.arraySize,
    count: endpoints.length,
    endpoints,
  };
}
